#!/usr/bin/env node
/**
 * Hosted MCP server bootstrap (ADR-0005). Composes the HTTP auth boundary,
 * a real PostgreSQL membership resolver (the live authority), shared
 * admission, shared search infrastructure and per-scope tenant caches, then
 * serves the MCP tools enabled for hosted execution. Rollout slice 2 adds
 * web_search and fetch_content next to the memory slice; the local stdio
 * server (src/index.ts) is untouched.
 *
 * Requires explicit configuration; on missing pieces it prints the exact
 * setup instructions and exits instead of guessing.
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { importSPKI, importPKCS8, jwtVerify, SignJWT } from "jose";
import { LRUCache } from "lru-cache";
import { Server as McpServer } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { PostgresMembershipResolver } from "../identity/postgres-membership.js";
import { InvocationError } from "../runtime/request-context.js";
import { createHostedHttpAuthHandler } from "../runtime/hosted-http-auth.js";
import {
  JwtVerificationKeyRing,
  type JwtSignatureAlgorithm,
  type JwtVerificationKey,
} from "../runtime/jwt-key-ring.js";
import { ToolDispatcher } from "../runtime/tool-dispatcher.js";
import { InMemoryInvocationAdmission, type RateLimits } from "../runtime/invocation-admission.js";
import { TransformersEmbeddingProvider } from "../cache/embedding.js";
import { DEFAULT_SEARCH_CACHE_TTL_MS } from "../cache/search-ttl.js";
import { SQLiteVectorStore } from "../cache/sqlite-store.js";
import { resolveSemanticSimilarityThreshold, SemanticCache } from "../cache/semantic-cache.js";
import { EntityGraph } from "../graph/entity-graph.js";
import { KnowledgeEmbeddingQueue, KnowledgeIndex } from "../knowledge/index-store.js";
import {
  closeSharedSqlite,
  openSharedSqlite,
  purgeExpiredCacheRows,
  purgeTenantWorkspaceData,
  serializeScopeKey,
} from "../storage/sqlite-handle.js";
import { createFetchRateLimiter, createSearchRateLimiter, type TokenBucket } from "../rate-limiter.js";
import type { SearchProvider } from "../providers/base.js";
import { buildProviders, isProviderConfigurable } from "../providers/registry.js";
import { ProviderHealthTracker } from "../providers/health.js";
import { SearchIntentDetector } from "../search/intent.js";
import { SearchTraceHistory, createSearchHandler } from "../tools/search.js";
import { createFetchHandler } from "../tools/fetch.js";
import { createKnowledgeHandlers } from "../tools/knowledge.js";
import { createResearchHandler } from "../tools/research.js";
import { TOOL_DEFINITIONS } from "../tools/definitions.js";
import { createClearCacheHandler } from "../tools/cache.js";
import { createMemoryHandlers } from "../tools/memory.js";
import { textResult, type ToolResult } from "../tools/types.js";
import { BrowserManager } from "../runtime/browser-manager.js";
import { TenantStoreCache, ScopeCache } from "./tenant-stores.js";
import { UsageCounters } from "./usage.js";
import {
  deriveKeyId,
  isValidAdminToken,
  resolveAdditionalPublicKeySpecs,
  resolveAdminBind,
  resolveAdminRateLimit,
  resolvePort,
  resolvePostgresSsl,
  resolveRateLimits,
} from "./config.js";
import { startProvisioningServer } from "./provisioning.js";
import { ContentFetcher, validateReaderFallbackUrl, type FetchArticle } from "../fetch-module.js";
import { logEvent } from "../observability/logger.js";
import { MetricsRegistry } from "../observability/metrics.js";
import { drainHttpServer } from "../runtime/graceful-close.js";
import { closeGuardedHttpAgents } from "../security/guarded-fetch.js";
import { HostCooldownTracker } from "../security/politeness.js";
import { RobotsChecker } from "../security/robots.js";
import { parseEnvBool } from "../runtime/env.js";
import { SERVER_VERSION } from "../version.js";

function requireEnv(name: string, validate?: (value: string) => boolean): string {
  const value = (process.env[name] ?? "").trim();
  if (!value || (validate && !validate(value))) {
    console.error(`Hosted bootstrap requires ${name}${validate ? " (value failed validation)" : ""}.`);
    process.exit(1);
  }
  return value;
}
function requireInt(name: string, min = 1): number {
  const value = Number(process.env[name] ?? "");
  if (!Number.isSafeInteger(value) || value < min) {
    console.error(`Hosted bootstrap requires ${name} to be a positive integer (>= ${min}).`);
    process.exit(1);
  }
  return value;
}

let port: number;
try {
  port = resolvePort(process.env.HOSTED_HTTP_PORT, "HOSTED_HTTP_PORT", { defaultPort: 8080, allowZero: true });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
const bind = process.env.HOSTED_BIND ?? "0.0.0.0";
const adminPortRaw = process.env.HOSTED_ADMIN_PORT?.trim();
let adminPort: number | null = null;
if (adminPortRaw) {
  try {
    adminPort = resolvePort(adminPortRaw, "HOSTED_ADMIN_PORT", { allowZero: true });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
const issuer = requireEnv("HOSTED_ISSUER", (v) => v.startsWith("https://"));
const audience = requireEnv("HOSTED_AUDIENCE", (v) => v.startsWith("https://"));
const allowedOrigins = requireEnv("HOSTED_ALLOWED_ORIGINS")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
const algorithm = process.env.HOSTED_JWT_ALGORITHM ?? "ES256";
if (!["ES256", "RS256", "EdDSA"].includes(algorithm)) {
  console.error("HOSTED_JWT_ALGORITHM must be one of ES256, RS256, EdDSA.");
  process.exit(1);
}
const keyPem = readFileSync(requireEnv("HOSTED_PUBLIC_KEY_FILE"), "utf8");
const membershipUrl = requireEnv(
  "HOSTED_MEMBERSHIP_DATABASE_URL",
  (v) => v.startsWith("postgres://") || v.startsWith("postgresql://"),
);
const appDb = requireEnv("HOSTED_APP_DB");
const admit = {
  global: requireInt("HOSTED_ADMIT_GLOBAL"),
  tenant: requireInt("HOSTED_ADMIT_TENANT"),
  workspace: requireInt("HOSTED_ADMIT_WORKSPACE"),
  principal: requireInt("HOSTED_ADMIT_PRINCIPAL"),
};
let rateLimits: RateLimits | undefined;
try {
  rateLimits = resolveRateLimits(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
const maxTenantStores = Number(process.env.HOSTED_MAX_TENANT_STORES ?? "64");
const maxScopeCaches = Number(process.env.HOSTED_MAX_SCOPE_CACHES ?? "64");
const lookupConcurrency = Number(process.env.HOSTED_LOOKUP_CONCURRENCY ?? "8");
const lookupTimeoutMs = Number(process.env.HOSTED_LOOKUP_TIMEOUT_MS ?? "2000");
const fetchWaitUntil = process.env.HOSTED_FETCH_WAIT_UNTIL === "domcontentloaded" ? "domcontentloaded" : "networkidle";
let readerFallbackUrl: string | undefined;
try {
  readerFallbackUrl = validateReaderFallbackUrl(process.env.HOSTED_READER_FALLBACK_URL, "HOSTED_READER_FALLBACK_URL");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
const healthTracker = new ProviderHealthTracker();
// Hosted mode must not retain cross-tenant raw queries in a shared process-wide trace list.
const traces = new SearchTraceHistory(0);
const intentDetector = new SearchIntentDetector();
const embeddingProvider = new TransformersEmbeddingProvider(undefined, { loadWaitMs: 0 });
embeddingProvider.warmUp();
const defaultProviders = (process.env.BRAVE_SEARCH_API_KEY ?? "").trim()
  ? "brave,duckduckgo,marginalia,bing"
  : "duckduckgo,marginalia,bing";
const sharedProviders: SearchProvider[] = buildProviders(
  (process.env.SEARCH_PROVIDERS ?? defaultProviders)
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((name) => Boolean(name) && isProviderConfigurable(name)),
  { cacheEmptyResults: false },
);

// Shared Chromium process + authenticated loopback egress proxy; every hosted
// fetch receives an ephemeral isolated BrowserContext closed in finally.
const maxConcurrentPagesRaw = Number.parseInt(process.env.HOSTED_MAX_CONCURRENT_PAGES ?? "8", 10);
const maxConcurrentPages =
  Number.isSafeInteger(maxConcurrentPagesRaw) && maxConcurrentPagesRaw > 0 ? maxConcurrentPagesRaw : 8;
const browserManager = new BrowserManager({
  isolatedContext: true,
  autoInstall: false,
  maxConcurrentPages,
});
if (process.env.HOSTED_SKIP_BROWSER_PREFLIGHT !== "1") {
  try {
    browserManager.assertAvailable();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

let dbSsl: ReturnType<typeof resolvePostgresSsl>;
try {
  dbSsl = resolvePostgresSsl(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

// Extractable import is required by the key-pair match check below; the key
// is already process-readable from the PEM file, so this is not a weakening.
const verificationKey = await importSPKI(keyPem, algorithm, { extractable: true }).catch((error: unknown) => {
  console.error(
    `HOSTED_PUBLIC_KEY_FILE is not a valid SPKI public key: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
});
const primaryKid = (process.env.HOSTED_PUBLIC_KEY_KID ?? "").trim() || deriveKeyId(keyPem);
let keyRing: JwtVerificationKeyRing;
try {
  const ringEntries: JwtVerificationKey[] = [{ kid: primaryKid, key: verificationKey }];
  for (const extra of resolveAdditionalPublicKeySpecs(process.env)) {
    const extraPem = readFileSync(extra.file, "utf8");
    const extraKey = await importSPKI(extraPem, algorithm, { extractable: true });
    ringEntries.push({ kid: extra.kid, key: extraKey });
  }
  keyRing = new JwtVerificationKeyRing(algorithm as JwtSignatureAlgorithm, ringEntries);
} catch (error) {
  console.error(
    `Hosted JWT verification key ring failed validation: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}

const resolver = new PostgresMembershipResolver({
  connectionString: membershipUrl,
  issuer,
  maxConcurrentLookups: lookupConcurrency,
  lookupTimeoutMs,
  ssl: dbSsl,
});
try {
  await resolver.verifySchema();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  await resolver.close().catch(() => {
    /* ignore close error during fatal startup exit */
  });
  process.exit(1);
}
const sharedDb = openSharedSqlite(appDb);
const embeddingQueue = new KnowledgeEmbeddingQueue();
const storeCache = new TenantStoreCache({ appDbPath: appDb, maxStores: maxTenantStores, db: sharedDb });
const admission = new InMemoryInvocationAdmission(admit, rateLimits ? { rateLimits } : {});
const usage = new UsageCounters();
const metrics = new MetricsRegistry({
  admissionSnapshot: () => admission.getSnapshot(),
  embeddingQueueDepth: () => embeddingQueue.pendingChunks,
  postgresPoolStats: () => resolver.getPoolStats(),
});
let isShuttingDown = false;

const cleanupIntervalHours = Number.parseInt(process.env.CACHE_CLEANUP_INTERVAL_HOURS ?? "24", 10);
const cleanupIntervalMs =
  (Number.isNaN(cleanupIntervalHours) || cleanupIntervalHours <= 0 ? 24 : cleanupIntervalHours) * 60 * 60 * 1000;
const CONTENT_MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const cleanupTimer = setInterval(() => {
  try {
    const purged = purgeExpiredCacheRows(sharedDb, {
      contentMaxAgeMs: CONTENT_MAX_TTL_MS,
      defaultSearchTtlMs: DEFAULT_SEARCH_CACHE_TTL_MS,
    });
    if (purged.content > 0 || purged.semantic > 0) {
      console.error(
        `Hosted cache cleanup: removed ${purged.content} expired content and ${purged.semantic} expired semantic entries`,
      );
    }
  } catch (error) {
    console.error("Hosted cache cleanup error:", error);
  }
}, cleanupIntervalMs);
cleanupTimer.unref();

// Shared byte-bounded page cache (64 MiB cap) keyed by scope + URL so memory
// stays strictly bounded regardless of active tenant count.
const sharedPageCache = new LRUCache<string, FetchArticle>({
  max: 500,
  maxSize: 64 * 1024 * 1024,
  sizeCalculation: (article) =>
    Math.max(1, (article.fullText.length + article.content.length + article.title.length) * 2),
  ttl: 10 * 60 * 1000,
});
// Per-tenant/workspace search and fetch rate limiters prevent noisy-neighbor DoS.
const scopeSearchLimiters = new ScopeCache<TokenBucket>({ maxEntries: maxScopeCaches });
const scopeFetchLimiters = new ScopeCache<TokenBucket>({ maxEntries: maxScopeCaches });
const searchLimiterFor = (context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
  scopeSearchLimiters.get(serializeScopeKey(context.tenantId, context.workspaceId), () => createSearchRateLimiter());
const fetchLimiterFor = (context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
  scopeFetchLimiters.get(serializeScopeKey(context.tenantId, context.workspaceId), () => createFetchRateLimiter());
const semanticThreshold = resolveSemanticSimilarityThreshold(process.env.SEMANTIC_CACHE_THRESHOLD);
const searchCacheFor = (context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
  new SemanticCache(
    embeddingProvider,
    new SQLiteVectorStore(appDb, { context, db: sharedDb }),
    semanticThreshold,
    intentDetector,
  );
const sharedRobotsChecker = new RobotsChecker();
const sharedHostCooldowns = new HostCooldownTracker();
const hostedRespectRobotsTxt = parseEnvBool(process.env.RESPECT_ROBOTS_TXT, true);
const fetcherFor = (context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
  new ContentFetcher({
    cache: searchCacheFor(context),
    acquireBrowserContext: () => browserManager.acquireContext(),
    fetchWaitUntil,
    readerFallbackUrl,
    detectIntent: null,
    pageCache: sharedPageCache,
    pageCacheKeyPrefix: `${serializeScopeKey(context.tenantId, context.workspaceId)}\0`,
    respectRobotsTxt: hostedRespectRobotsTxt,
    robotsChecker: sharedRobotsChecker,
    hostCooldowns: sharedHostCooldowns,
  });

const memoryHandlers = {
  async remember(args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]): Promise<ToolResult> {
    return createMemoryHandlers({ sessionMemory: storeCache.memoryFor(context) }).remember(args);
  },
  async recall(args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]): Promise<ToolResult> {
    return createMemoryHandlers({ sessionMemory: storeCache.memoryFor(context) }).recall(args);
  },
  async forget(args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]): Promise<ToolResult> {
    return createMemoryHandlers({ sessionMemory: storeCache.memoryFor(context) }).forget(args);
  },
};

// Per-request tool facades: each request creates lightweight handlers bound to
// its own RequestContext over the shared SQLite handle and shared search/browser
// infrastructure, preventing deadline/signal/principal pinning across requests.
const searchToolFor = (context: Parameters<TenantStoreCache["memoryFor"]>[0]) => {
  const cache = searchCacheFor(context);
  const fetcher = fetcherFor(context);
  return createSearchHandler({
    searchLimiter: searchLimiterFor(context),
    cache: () => cache,
    providers: () => sharedProviders,
    healthTracker: () => healthTracker,
    intentDetector,
    crossLingual: null,
    reranker: null,
    fetchPage: (url: string, signal?: AbortSignal) => fetcher.fetchPage(url, signal),
    traces,
  });
};
const fetchToolFor = (context: Parameters<TenantStoreCache["memoryFor"]>[0]) => {
  const fetcher = fetcherFor(context);
  return createFetchHandler({
    fetchLimiter: fetchLimiterFor(context),
    fetchContent: (url: string, forceRefresh: boolean, signal?: AbortSignal) =>
      fetcher.fetchContent(url, forceRefresh, signal),
  });
};
const knowledgeFor = (context: Parameters<TenantStoreCache["memoryFor"]>[0]) => {
  const knowledgeIndex = new KnowledgeIndex(appDb, {
    context,
    embeddingProvider,
    db: sharedDb,
    embeddingQueue,
  });
  const entityGraph = new EntityGraph(appDb, { context, db: sharedDb });
  const fetcher = fetcherFor(context);
  const embed = (text: string, signal?: AbortSignal) => embeddingProvider.getEmbedding(text, { signal });
  const tenantFetchLimiter = fetchLimiterFor(context);
  const handlers = createKnowledgeHandlers({
    knowledgeIndex,
    entityGraph,
    embed,
    fetchContent: (url: string, forceRefresh: boolean, signal?: AbortSignal) =>
      fetcher.fetchContent(url, forceRefresh, signal),
    fetchLimiter: tenantFetchLimiter,
    allowedDirs: () => [],
    context,
  });
  const research = createResearchHandler({
    search: async (innerArgs: unknown, signal?: AbortSignal) => searchToolFor(context)(innerArgs, signal),
    fetchContent: (url: string, forceRefresh: boolean, signal?: AbortSignal) =>
      fetcher.fetchContent(url, forceRefresh, signal),
    fetchLimiter: tenantFetchLimiter,
    knowledgeIndex,
    entityGraph,
    embed,
    context,
  });
  return { knowledgeIndex, entityGraph, handlers, research };
};

const hostedHandlers = {
  remember: { permission: "memory:write" as const, modes: ["hosted"] as const, handler: memoryHandlers.remember },
  recall: { permission: "memory:read" as const, modes: ["hosted"] as const, handler: memoryHandlers.recall },
  forget: { permission: "memory:write" as const, modes: ["hosted"] as const, handler: memoryHandlers.forget },
  web_search: {
    permission: "search:read" as const,
    modes: ["hosted"] as const,
    handler: async (args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
      searchToolFor(context)(args, context.signal),
  },
  fetch_content: {
    permission: "content:read" as const,
    modes: ["hosted"] as const,
    handler: async (args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
      fetchToolFor(context)(args, context.signal),
  },
  search_index: {
    permission: "knowledge:read" as const,
    modes: ["hosted"] as const,
    handler: async (args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
      knowledgeFor(context).handlers.search_index(args, context.signal),
  },
  list_index: {
    permission: "knowledge:read" as const,
    modes: ["hosted"] as const,
    handler: async (args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
      knowledgeFor(context).handlers.list_index(args),
  },
  find_related: {
    permission: "knowledge:read" as const,
    modes: ["hosted"] as const,
    handler: async (args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
      knowledgeFor(context).handlers.find_related(args),
  },
  ingest_document: {
    permission: "knowledge:write" as const,
    modes: ["hosted"] as const,
    handler: async (args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
      knowledgeFor(context).handlers.ingest_document(args, context.signal),
  },
  index_url: {
    permission: "knowledge:write" as const,
    modes: ["hosted"] as const,
    handler: async (args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
      knowledgeFor(context).handlers.index_url(args, context.signal),
  },
  research: {
    permission: "knowledge:write" as const,
    modes: ["hosted"] as const,
    handler: async (args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
      knowledgeFor(context).research(args, context.signal),
  },
  server_status: {
    permission: "status:read" as const,
    modes: ["hosted"] as const,
    handler: async (_args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]) => hostedStatus(context),
  },
  forget_document: {
    permission: "knowledge:write" as const,
    modes: ["hosted"] as const,
    handler: async (args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
      knowledgeFor(context).handlers.forget_document(args),
  },
  clear_cache: {
    permission: "cache:manage" as const,
    modes: ["hosted"] as const,
    handler: async (args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
      createClearCacheHandler({
        cache: () => searchCacheFor(context),
        sessionMemory: () => storeCache.memoryFor(context),
      })(args),
  },
};

const dispatcher = new ToolDispatcher(hostedHandlers, { admission });

// Tenant-safe status: every store stat comes from the caller's own scope;
// process-wide fields (recent searches, cache path, browser internals) and
// any cross-tenant detail are deliberately absent. Provider availability is
// service-level information, reduced to name + available.
const startedAt = Date.now();
function hostedStatus(context: Parameters<TenantStoreCache["memoryFor"]>[0]): ToolResult {
  const bundle = knowledgeFor(context);
  const payload = {
    providers: sharedProviders.map((provider) => ({
      name: provider.name,
      available: healthTracker.getSnapshot(provider.name).available,
    })),
    config: {
      mode: "hosted",
      tenantId: context.tenantId,
      workspaceId: context.workspaceId,
      principalId: context.principalId,
      hostedEnabledTools: Object.keys(hostedHandlers).length,
    },
    memory: storeCache.memoryFor(context).getStats(),
    knowledgeIndex: bundle.knowledgeIndex.getStats(),
    entityGraph: bundle.entityGraph.getStats(),
    cache: searchCacheFor(context).getCacheStats(),
    uptime_seconds: Math.floor((Date.now() - startedAt) / 1000),
  };
  const summary = `Hosted status for ${context.tenantId}/${context.workspaceId}: ${payload.memory.count} memory notes, ${payload.knowledgeIndex.docCount} knowledge docs, ${payload.entityGraph.linkCount} graph links; providers: ${payload.providers.map((p) => `${p.name}=${p.available ? "up" : "down"}`).join(", ")}.`;
  return textResult(summary, payload);
}

const requestTimeoutMs = Number(process.env.HOSTED_REQUEST_TIMEOUT_MS ?? "30000");
const server = createServer(
  createHostedHttpAuthHandler({
    authorization: {
      issuer,
      audience,
      algorithm: algorithm as "ES256" | "RS256" | "EdDSA",
      verificationKey: keyRing,
      resolveMembership: resolver.resolveMembership,
    },
    allowedOrigins,
    scopesSupported: [
      "memory:read",
      "memory:write",
      "search:read",
      "content:read",
      "knowledge:read",
      "knowledge:write",
      "status:read",
      "cache:manage",
    ],
    requestTimeoutMs,
    stateless: true,
    probes: {
      isReady: async () => {
        if (isShuttingDown || !sharedDb.open) return false;
        try {
          sharedDb.prepare("SELECT 1").get();
        } catch {
          return false;
        }
        return resolver.checkHealth();
      },
      metrics: () => metrics.renderPrometheus(),
    },
    onAuthorized: async (req, res, context) => {
      const mcp = new McpServer(
        { name: "search-memory-hosted", version: SERVER_VERSION },
        { capabilities: { tools: {} } },
      );
      const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
      mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOL_DEFINITIONS }));
      mcp.setRequestHandler(CallToolRequestSchema, async (request) => {
        const tool = request.params.name;
        const callStartedAt = performance.now();
        try {
          const result = await dispatcher.call(tool, request.params.arguments, context);
          const durationMs = Math.round(performance.now() - callStartedAt);
          usage.record(context.tenantId, context.workspaceId, tool, true);
          metrics.observeToolCall(tool, "ok", durationMs);
          logEvent("info", "hosted_tool_call", {
            requestId: context.requestId,
            tenantId: context.tenantId,
            workspaceId: context.workspaceId,
            tool,
            durationMs,
            outcome: "ok",
          });
          return result;
        } catch (error) {
          const durationMs = Math.round(performance.now() - callStartedAt);
          usage.record(context.tenantId, context.workspaceId, tool, false);
          if (error instanceof McpError) {
            metrics.observeToolCall(tool, "error", durationMs, "invalid_params");
            throw error;
          }
          if (error instanceof InvocationError && error.code === "unknown_tool") {
            metrics.observeToolCall(tool, "error", durationMs, "unknown_tool");
            throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${tool}`);
          }
          if (error instanceof z.ZodError) {
            metrics.observeToolCall(tool, "error", durationMs, "invalid_params");
            throw new McpError(
              ErrorCode.InvalidParams,
              `Invalid arguments: ${error.issues.map((issue) => issue.message).join("; ")}`,
            );
          }
          const code = error instanceof InvocationError ? error.code : "internal_error";
          metrics.observeToolCall(tool, "error", durationMs, code);
          logEvent(code === "internal_error" ? "error" : "warn", "hosted_tool_call", {
            requestId: context.requestId,
            tenantId: context.tenantId,
            workspaceId: context.workspaceId,
            tool,
            durationMs,
            outcome: "error",
            errorCode: code,
            ...(code === "internal_error" ? { error } : {}),
          });
          return { content: [{ type: "text", text: `Request rejected: ${code}` }], isError: true };
        }
      });
      res.once("close", () => {
        void mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res);
    },
  }),
);

const shuttingDownHooks: Array<() => Promise<void>> = [];
const shutdownTimeoutRaw = Number(process.env.HOSTED_SHUTDOWN_TIMEOUT_MS ?? "10000");
const shutdownTimeoutMs =
  Number.isSafeInteger(shutdownTimeoutRaw) && shutdownTimeoutRaw > 0 ? shutdownTimeoutRaw : 10_000;
let shutdownPromise: Promise<void> | null = null;
const shuttingDown = (exitCode = 0): Promise<void> => {
  if (shutdownPromise) return shutdownPromise;
  isShuttingDown = true;
  shutdownPromise = (async () => {
    logEvent("info", "hosted_shutdown_start", { exitCode });
    const forceTimer = setTimeout(() => {
      logEvent("error", "hosted_shutdown_timeout", { timeoutMs: shutdownTimeoutMs });
      process.exit(exitCode || 1);
    }, shutdownTimeoutMs + 5_000);
    forceTimer.unref();

    await drainHttpServer(server, shutdownTimeoutMs);
    await browserManager.close();
    clearInterval(cleanupTimer);
    metrics.close();
    sharedPageCache.clear();
    scopeSearchLimiters.closeAll();
    scopeFetchLimiters.closeAll();
    try {
      await embeddingQueue.flush();
    } catch (error) {
      logEvent("warn", "hosted_embedding_flush_failed", { error });
    }
    for (const hook of shuttingDownHooks.splice(0)) {
      try {
        await hook();
      } catch (error) {
        logEvent("warn", "hosted_shutdown_hook_failed", { error });
      }
    }
    await resolver.close();
    storeCache.close();
    await closeGuardedHttpAgents();
    closeSharedSqlite(sharedDb);
    clearTimeout(forceTimer);
    logEvent("info", "hosted_shutdown_complete", { exitCode });
    process.exit(exitCode);
  })();
  return shutdownPromise;
};
process.on("SIGINT", () => {
  void shuttingDown(0);
});
process.on("SIGTERM", () => {
  void shuttingDown(0);
});
process.on("unhandledRejection", (reason) => {
  logEvent("error", "hosted_unhandled_rejection", { error: reason instanceof Error ? reason : String(reason) });
  void shuttingDown(1);
});
process.on("uncaughtException", (error) => {
  logEvent("error", "hosted_uncaught_exception", { error });
  void shuttingDown(1);
});

server.headersTimeout = 10_000;
server.requestTimeout = Math.max(15_000, requestTimeoutMs + 5_000);
server.keepAliveTimeout = 5_000;
server.maxConnections = 512;
server.on("error", (error) => {
  logEvent("error", "hosted_http_server_error", { error });
  void shuttingDown(1);
});

// Provisioning surface (Faz C, ADR-0006): validate & start before opening the
// public MCP listener so a misconfigured admin server fails fast before traffic arrives.
if (adminPort !== null) {
  const adminBind = resolveAdminBind(process.env);
  const adminRateLimit = resolveAdminRateLimit(process.env);
  const adminToken = requireEnv("HOSTED_ADMIN_TOKEN", isValidAdminToken);
  const adminDatabaseUrl = requireEnv("HOSTED_ADMIN_DATABASE_URL");
  const privatePemFile = requireEnv("HOSTED_TOKEN_PRIVATE_KEY_FILE");
  const tokenPrivateKey = await importPKCS8(readFileSync(privatePemFile, "utf8"), algorithm);
  // Key-pair probe: a token signed by the mint key must verify with the
  // hosted server's verification key; a mismatched pair is a startup error.
  const probe = await new SignJWT({ probe: true })
    .setProtectedHeader({ alg: algorithm, typ: "JWT", kid: primaryKid })
    .setIssuedAt()
    .setIssuer("keypair-probe")
    .setExpirationTime("5m")
    .sign(tokenPrivateKey);
  try {
    await jwtVerify(probe, keyRing.select(primaryKid).key, { issuer: "keypair-probe", algorithms: [algorithm] });
  } catch {
    console.error("HOSTED_TOKEN_PRIVATE_KEY_FILE does not match HOSTED_PUBLIC_KEY_FILE.");
    process.exit(1);
  }
  const provisioning = await startProvisioningServer({
    adminPort,
    adminToken,
    operatorDatabaseUrl: adminDatabaseUrl,
    ssl: dbSsl,
    issuer,
    audience,
    tokenPrivateKey,
    tokenAlgorithm: algorithm as "ES256" | "RS256" | "EdDSA",
    tokenKid: primaryKid,
    bind: adminBind,
    hostedEnabledTools: Object.keys(hostedHandlers).length,
    usageSnapshot: () => usage.snapshot(),
    rateLimit: adminRateLimit,
    purgeScopeData: (target) => {
      sharedPageCache.clear();
      return purgeTenantWorkspaceData(sharedDb, target);
    },
  });
  shuttingDownHooks.push(async () => {
    try {
      await provisioning.close();
    } catch {
      /* already closed */
    }
  });
  console.error(`Provisioning API listening on ${adminBind}:${provisioning.port} (operator token auth).`);
  console.error(
    adminRateLimit
      ? `Admin rate limit: ${adminRateLimit.limit} requests per ${adminRateLimit.windowMs}ms window per peer.`
      : "Admin rate limit: disabled (set HOSTED_ADMIN_RATE_LIMIT and HOSTED_ADMIN_RATE_WINDOW_MS to enable).",
  );
}

server.listen(port, bind, () => {
  const bound = server.address();
  const boundPort = bound && typeof bound === "object" ? bound.port : port;
  console.error(`Hosted MCP server listening on ${bind}:${boundPort}`);
  console.error(
    `Tools: ${TOOL_DEFINITIONS.length} advertised, ${Object.keys(hostedHandlers).length} hosted-enabled (all 12; tenant-safe server_status included).`,
  );
  console.error(
    `Authority: ${issuer}; admission caps global=${admit.global} tenant=${admit.tenant} workspace=${admit.workspace} principal=${admit.principal}.`,
  );
  console.error(
    rateLimits
      ? `Rate limits: global=${rateLimits.global} tenant=${rateLimits.tenant} workspace=${rateLimits.workspace} principal=${rateLimits.principal} per ${rateLimits.windowMs}ms window.`
      : "Rate limits: disabled (concurrency-only; set HOSTED_RATE_WINDOW_MS to enable).",
  );
});
