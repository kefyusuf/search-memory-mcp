#!/usr/bin/env node
import { realpathSync } from "node:fs";
import type Database from "better-sqlite3";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { TransformersEmbeddingProvider } from "./cache/embedding.js";
import { SQLiteVectorStore } from "./cache/sqlite-store.js";
import { resolveSemanticSimilarityThreshold, SemanticCache } from "./cache/semantic-cache.js";
import { CrossLingualEngine } from "./cache/crosslingual.js";
import { createSearchRateLimiter, createFetchRateLimiter, type TokenBucket } from "./rate-limiter.js";
import type { SearchProvider } from "./providers/base.js";
import { ProviderHealthTracker } from "./providers/health.js";
import { buildProviders, isProviderConfigurable } from "./providers/registry.js";
import { SearchIntentDetector, type IntentDetector } from "./search/intent.js";
import { CrossEncoderReranker } from "./search/rerank.js";
import { ContentFetcher, validateReaderFallbackUrl } from "./fetch-module.js";
import { KnowledgeIndex } from "./knowledge/index-store.js";
import { SessionMemory } from "./memory/session-memory.js";
import { EntityGraph } from "./graph/entity-graph.js";
import { createLocalRequestContext, InvocationError } from "./runtime/request-context.js";
import { SERVER_VERSION } from "./version.js";
import { parseEnvBool, parseMaxNotes } from "./runtime/env.js";
import { ToolDispatcher } from "./runtime/tool-dispatcher.js";
import { BrowserManager } from "./runtime/browser-manager.js";
import { checkSqliteBinding } from "./runtime/native-check.js";
import { resolveCacheDbPath } from "./runtime/db-path.js";
import {
  checkSqliteIntegrity,
  closeSharedSqlite,
  openSharedSqlite,
  rebuildDisposableCacheTables,
  runLocalSqliteMigrations,
} from "./storage/sqlite-handle.js";
import { logEvent } from "./observability/logger.js";
import { closeGuardedHttpAgents } from "./security/guarded-fetch.js";
import { TOOL_DEFINITIONS } from "./tools/definitions.js";
import { createClearCacheHandler } from "./tools/cache.js";
import { createFetchHandler } from "./tools/fetch.js";
import { createKnowledgeHandlers } from "./tools/knowledge.js";
import { createMemoryHandlers } from "./tools/memory.js";
import { createResearchHandler } from "./tools/research.js";
import { createSearchHandler, SearchTraceHistory } from "./tools/search.js";
import { createStatusHandler } from "./tools/status.js";
import type { ToolResult } from "./tools/types.js";

// --- Types & Schemas ---

export { SearchSchema } from "./tools/search.js";

// --- Env Configuration ---

function getEnvArray(key: string, defaultVal: string): string[] {
  const raw = process.env[key] || defaultVal;
  return raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function getEnv(key: string, defaultVal: string): string {
  return process.env[key] || defaultVal;
}

function getEnvBool(key: string, defaultVal: boolean): boolean {
  return parseEnvBool(process.env[key], defaultVal);
}

// --- Server Implementation ---

export { SERVER_VERSION };

export class WebSearchServer {
  private server: Server;
  private dispatcher: ToolDispatcher<ToolResult>;
  private browserManager: BrowserManager;
  private browserShuttingDown = false;
  private cleanupTimer: NodeJS.Timeout;
  private cache: SemanticCache;
  private crossLingual: CrossLingualEngine | null = null;
  private searchLimiter: TokenBucket;
  private fetchLimiter: TokenBucket;
  private providers: SearchProvider[] = [];
  private healthTracker = new ProviderHealthTracker();
  private enableCrosslingual: boolean;
  private fetchWaitUntil: "domcontentloaded" | "networkidle";
  private cacheDbPath: string;
  private db: Database.Database;
  private contentFetcher: ContentFetcher;
  private intentDetector: IntentDetector;
  private knowledgeIndex: KnowledgeIndex;
  private embeddingProvider: TransformersEmbeddingProvider;
  private reranker: CrossEncoderReranker | null = null;
  private sessionMemory: SessionMemory;
  private entityGraph: EntityGraph;
  private readonly traces = new SearchTraceHistory();
  private readonly searchTool: (args: unknown, signal?: AbortSignal) => Promise<ToolResult>;
  private readonly statusTool: () => Promise<ToolResult>;
  private readonly startedAt = Date.now();

  constructor(intentDetector: IntentDetector = new SearchIntentDetector()) {
    this.server = new Server(
      {
        name: "search-memory-mcp",
        version: SERVER_VERSION,
      },
      {
        capabilities: {
          tools: {},
        },
      },
    );

    this.enableCrosslingual = getEnvBool("ENABLE_CROSSLINGUAL", false);
    this.fetchWaitUntil =
      getEnv("FETCH_WAIT_UNTIL", "networkidle") === "domcontentloaded" ? "domcontentloaded" : "networkidle";
    this.cacheDbPath = resolveCacheDbPath({ envPath: process.env.CACHE_DB_PATH });
    this.intentDetector = intentDetector;

    // Initialize Semantic Cache with SQLite for persistence. The router and content
    // cache share one detector so ambiguous requests do not create duplicate models.
    // Queries never wait for the model to load (keyword-only until it is ready);
    // knowledge-index embedding still waits so no document is left without vectors.
    const embeddingProvider = new TransformersEmbeddingProvider(undefined, { loadWaitMs: 0 });
    this.embeddingProvider = embeddingProvider;
    this.db = openSharedSqlite(this.cacheDbPath);
    try {
      const integrity = checkSqliteIntegrity(this.db);
      if (!integrity.ok) {
        logEvent("warn", "sqlite_integrity_failed_rebuilding_cache", {
          dbPath: this.cacheDbPath,
          messages: integrity.messages,
        });
        rebuildDisposableCacheTables(this.db);
        const recheck = checkSqliteIntegrity(this.db);
        if (!recheck.ok) {
          throw new Error(
            `Local SQLite database at ${this.cacheDbPath} failed integrity_check (${recheck.messages.join("; ")}). Back up and remove or repair the file before restarting.`,
          );
        }
      }
      runLocalSqliteMigrations(this.db);
      const vectorStore = new SQLiteVectorStore(this.cacheDbPath, { db: this.db });
      const semanticThreshold = resolveSemanticSimilarityThreshold(process.env.SEMANTIC_CACHE_THRESHOLD);
      this.cache = new SemanticCache(embeddingProvider, vectorStore, semanticThreshold, this.intentDetector);
      this.knowledgeIndex = new KnowledgeIndex(this.cacheDbPath, { embeddingProvider, db: this.db });
      this.sessionMemory = new SessionMemory(this.cacheDbPath, {
        maxNotes: parseMaxNotes(process.env.MEMORY_MAX_NOTES),
        db: this.db,
      });
      this.entityGraph = new EntityGraph(this.cacheDbPath, { db: this.db });
    } catch (error) {
      closeSharedSqlite(this.db);
      throw error;
    }

    if (getEnvBool("ENABLE_RERANKER", false)) {
      this.reranker = new CrossEncoderReranker();
      console.error("Cross-encoder reranker enabled (models download on first use).");
    }
    const cleanupIntervalHours = parseInt(getEnv("CACHE_CLEANUP_INTERVAL_HOURS", "24"), 10);
    const cleanupIntervalMs =
      (Number.isNaN(cleanupIntervalHours) || cleanupIntervalHours <= 0 ? 24 : cleanupIntervalHours) * 60 * 60 * 1000;
    this.cleanupTimer = setInterval(() => {
      try {
        const purged = this.cache.deleteExpired();
        if (purged.content > 0 || purged.semantic > 0) {
          logEvent("info", "cache_cleanup", {
            expiredContent: purged.content,
            expiredSemantic: purged.semantic,
          });
        }
      } catch (error) {
        logEvent("error", "cache_cleanup_error", { error });
      }
    }, cleanupIntervalMs);
    this.cleanupTimer.unref();

    if (this.enableCrosslingual) {
      this.crossLingual = new CrossLingualEngine();
    }

    this.searchLimiter = createSearchRateLimiter();
    this.fetchLimiter = createFetchRateLimiter();
    const maxPagesRaw = Number.parseInt(getEnv("BROWSER_MAX_CONCURRENT_PAGES", "8"), 10);
    const maxConcurrentPages = Number.isSafeInteger(maxPagesRaw) && maxPagesRaw > 0 ? maxPagesRaw : 8;
    this.browserManager = new BrowserManager({
      isolatedContext: false,
      autoInstall: true,
      maxConcurrentPages,
    });
    this.contentFetcher = new ContentFetcher({
      cache: this.cache,
      acquireBrowserContext: () => this.browserManager.acquireContext(),
      fetchWaitUntil: this.fetchWaitUntil,
      readerFallbackUrl: validateReaderFallbackUrl(process.env.READER_FALLBACK_URL, "READER_FALLBACK_URL"),
      detectIntent: this.enableCrosslingual ? (text) => this.cache.detectIntent(text) : null,
      respectRobotsTxt: getEnvBool("RESPECT_ROBOTS_TXT", false),
    });

    this.setupProviders();
    const loadContent = (url: string, forceRefresh: boolean, signal?: AbortSignal) =>
      this.contentFetcher.fetchContent(url, forceRefresh, signal);
    const fetchContent = createFetchHandler({ fetchLimiter: this.fetchLimiter, fetchContent: loadContent });
    const knowledge = createKnowledgeHandlers({
      knowledgeIndex: this.knowledgeIndex,
      entityGraph: this.entityGraph,
      embed: (text, signal) => this.embeddingProvider.getEmbedding(text, { signal }),
      fetchContent: loadContent,
      fetchLimiter: this.fetchLimiter,
    });
    const memory = createMemoryHandlers({ sessionMemory: this.sessionMemory });
    const clearCache = createClearCacheHandler({
      cache: () => this.cache,
      sessionMemory: () => this.sessionMemory,
    });
    this.searchTool = createSearchHandler({
      searchLimiter: this.searchLimiter,
      cache: () => this.cache,
      providers: () => this.providers,
      healthTracker: () => this.healthTracker,
      intentDetector: this.intentDetector,
      crossLingual: this.crossLingual,
      reranker: this.reranker,
      fetchPage: (url, signal) => this.contentFetcher.fetchPage(url, signal),
      traces: this.traces,
    });
    const research = createResearchHandler({
      search: (args, signal) => this.searchTool(args, signal),
      fetchContent: loadContent,
      fetchLimiter: this.fetchLimiter,
      knowledgeIndex: this.knowledgeIndex,
      entityGraph: this.entityGraph,
      embed: (text, signal) => this.embeddingProvider.getEmbedding(text, { signal }),
    });
    this.statusTool = createStatusHandler({
      providers: () => this.providers,
      healthTracker: () => this.healthTracker,
      cacheStats: () => this.cache.getCacheStats(),
      knowledgeStats: () => this.knowledgeIndex.getStats(),
      memoryStats: () => this.sessionMemory.getStats(),
      graphStats: () => this.entityGraph.getStats(),
      traces: this.traces,
      browserRunning: () => this.browserManager.isRunning(),
      crosslingualEnabled: this.enableCrosslingual,
      rerankerEnabled: this.reranker !== null,
      fetchWaitUntil: this.fetchWaitUntil,
      cacheDbPath: this.cacheDbPath,
      startedAt: this.startedAt,
    });
    // These stores and resource limits are process-local. Hosted execution stays
    // closed until each handler has tenant-scoped dependencies.
    this.dispatcher = new ToolDispatcher({
      web_search: {
        permission: "search:read",
        modes: ["local"],
        handler: (args, context) => this.handleSearch(args, context.signal),
      },
      fetch_content: {
        permission: "content:read",
        modes: ["local"],
        handler: (args, context) => fetchContent(args, context.signal),
      },
      research: {
        permission: "knowledge:write",
        modes: ["local"],
        handler: (args, context) => research(args, context.signal),
      },
      server_status: { permission: "status:read", modes: ["local"], handler: () => this.handleStatus() },
      ingest_document: {
        permission: "knowledge:write",
        modes: ["local"],
        handler: (args, context) => knowledge.ingest_document(args, context.signal),
      },
      index_url: {
        permission: "knowledge:write",
        modes: ["local"],
        handler: (args, context) => knowledge.index_url(args, context.signal),
      },
      search_index: {
        permission: "knowledge:read",
        modes: ["local"],
        handler: (args, context) => knowledge.search_index(args, context.signal),
      },
      list_index: { permission: "knowledge:read", modes: ["local"], handler: (args) => knowledge.list_index(args) },
      remember: { permission: "memory:write", modes: ["local"], handler: (args) => memory.remember(args) },
      recall: { permission: "memory:read", modes: ["local"], handler: (args) => memory.recall(args) },
      forget: { permission: "memory:write", modes: ["local"], handler: (args) => memory.forget(args) },
      find_related: { permission: "knowledge:read", modes: ["local"], handler: (args) => knowledge.find_related(args) },
      forget_document: {
        permission: "knowledge:write",
        modes: ["local"],
        handler: (args) => knowledge.forget_document(args),
      },
      clear_cache: { permission: "cache:manage", modes: ["local"], handler: (args) => clearCache(args) },
    });
    this.setupTools();
    this.setupShutdownHandlers();
  }

  private setupProviders() {
    // With a Brave Search API key, the API is the most reliable source, so it leads by default.
    const defaultOrder = process.env.BRAVE_SEARCH_API_KEY?.trim()
      ? "brave,duckduckgo,marginalia,bing"
      : "duckduckgo,marginalia,bing";
    const order = getEnvArray("SEARCH_PROVIDERS", defaultOrder);
    this.providers = buildProviders(order.filter((name) => this.providerIsConfigurable(name)));
  }

  private providerIsConfigurable(name: string): boolean {
    return isProviderConfigurable(name);
  }

  private shutdownListener: (() => void) | undefined;
  private closed = false;

  /** Finish pending Chromium initialization before closing context, proxy and browser. */
  private async closeBrowserResources(): Promise<void> {
    this.browserShuttingDown = true;
    await this.browserManager?.close();
  }

  private setupShutdownHandlers() {
    this.shutdownListener = () => {
      void this.shutdown();
    };
    process.on("SIGINT", this.shutdownListener);
    process.on("SIGTERM", this.shutdownListener);
    process.on("SIGHUP", this.shutdownListener);
  }

  /**
   * Releases process signal listeners, timers, browser, SQLite handles, and MCP server
   * without calling process.exit(). Safe to call multiple times (and in test afterEach hooks).
   */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.shutdownListener) {
      process.off("SIGINT", this.shutdownListener);
      process.off("SIGTERM", this.shutdownListener);
      process.off("SIGHUP", this.shutdownListener);
      this.shutdownListener = undefined;
    }
    clearInterval(this.cleanupTimer);
    await this.closeBrowserResources();
    try {
      await this.knowledgeIndex.flush?.();
    } catch (error) {
      logEvent("warn", "knowledge_flush_failed", { error });
    }
    this.contentFetcher?.close();
    this.cache?.close();
    this.knowledgeIndex?.close();
    this.sessionMemory?.close();
    this.entityGraph?.close();
    await closeGuardedHttpAgents();
    if (this.db) {
      closeSharedSqlite(this.db);
    }
    try {
      await this.server?.close();
    } catch (error) {
      logEvent("warn", "mcp_server_close_failed", { error });
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }

  /** Stdio keeps the event loop alive after cleanup, so exit explicitly. */
  private async shutdown(exitCode = 0): Promise<void> {
    if (this.browserShuttingDown) return; // ignore concurrent signals
    this.browserShuttingDown = true;
    logEvent("info", "local_shutdown_start", { exitCode });
    const forceTimer = setTimeout(() => {
      logEvent("error", "local_shutdown_timeout");
      process.exit(exitCode || 1);
    }, 10_000);
    forceTimer.unref();

    await this.close();
    clearTimeout(forceTimer);
    process.exit(exitCode);
  }

  private setupTools() {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: TOOL_DEFINITIONS,
    }));

    this.server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      const { name, arguments: args } = request.params;
      return this.callTool(
        name,
        args,
        createLocalRequestContext({
          requestId: String(extra.requestId),
          signal: extra.signal,
        }),
      );
    });
  }

  overrideSearchProvidersForTesting(providers: SearchProvider[]): void {
    if (process.env.NODE_ENV !== "test") {
      throw new Error("overrideSearchProvidersForTesting is only available during tests");
    }
    this.providers = providers;
    this.healthTracker = new ProviderHealthTracker();
  }

  async callTool(name: string, args: unknown, context: unknown): Promise<ToolResult> {
    try {
      return await this.dispatcher.call(name, args, context);
    } catch (error: unknown) {
      if (error instanceof McpError) {
        throw error;
      }
      if (error instanceof InvocationError && error.code === "unknown_tool") {
        throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${name}`);
      }
      if (error instanceof z.ZodError) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `Invalid arguments: ${error.issues.map((issue) => issue.message).join("; ")}`,
        );
      }
      let text: string;
      if (error instanceof InvocationError) {
        text = `Request rejected: ${error.code}`;
      } else {
        console.error(`[callTool:${name}]`, error);
        text = "Request failed (internal_error). Details are in the server log.";
      }
      return { content: [{ type: "text", text }], isError: true };
    }
  }

  private async handleSearch(args: unknown, signal?: AbortSignal) {
    return this.searchTool(args, signal);
  }

  private async handleStatus() {
    return this.statusTool();
  }

  /** Connects the MCP server to any transport; run() uses stdio. */
  async connect(transport: Transport): Promise<void> {
    await this.server.connect(transport);
  }

  async run() {
    await this.connect(new StdioServerTransport());
    console.error("Search Memory MCP Server running on stdio");
    // Start the embedding model download now, so the first tool calls rarely wait for it.
    this.embeddingProvider.warmUp();
  }
}

export function startLocalServer(): void {
  // Fail with instructions instead of a stack trace when the native SQLite module is missing.
  const sqliteHelp = checkSqliteBinding();
  if (sqliteHelp) {
    console.error(sqliteHelp);
    process.exit(1);
  }
  let server: WebSearchServer;
  try {
    server = new WebSearchServer();
  } catch (error) {
    logEvent("error", "local_initialization_failed", { error });
    process.exit(1);
  }
  process.on("unhandledRejection", (reason) => {
    logEvent("error", "local_unhandled_rejection", { error: reason instanceof Error ? reason : String(reason) });
    process.exit(1);
  });
  process.on("uncaughtException", (error) => {
    logEvent("error", "local_uncaught_exception", { error });
    process.exit(1);
  });
  server.run().catch((error) => {
    logEvent("error", "local_startup_failed", { error });
    process.exit(1);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  startLocalServer();
}
