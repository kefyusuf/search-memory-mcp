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
import { chromium, type Browser, type BrowserContext } from "playwright";
import { Server as McpServer } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { PostgresMembershipResolver } from "../identity/postgres-membership.js";
import { InvocationError } from "../runtime/request-context.js";
import { createHostedHttpAuthHandler } from "../runtime/hosted-http-auth.js";
import { ToolDispatcher } from "../runtime/tool-dispatcher.js";
import { InMemoryInvocationAdmission, type RateLimits } from "../runtime/invocation-admission.js";
import { TransformersEmbeddingProvider } from "../cache/embedding.js";
import { DEFAULT_SEARCH_CACHE_TTL_MS } from "../cache/search-ttl.js";
import { SQLiteVectorStore } from "../cache/sqlite-store.js";
import { SemanticCache } from "../cache/semantic-cache.js";
import { EntityGraph } from "../graph/entity-graph.js";
import { KnowledgeEmbeddingQueue, KnowledgeIndex } from "../knowledge/index-store.js";
import {
  closeSharedSqlite,
  openSharedSqlite,
  purgeExpiredCacheRows,
  serializeScopeKey,
} from "../storage/sqlite-handle.js";
import { createFetchRateLimiter, createSearchRateLimiter } from "../rate-limiter.js";
import type { SearchProvider } from "../providers/base.js";
import { buildProviders } from "../providers/registry.js";
import { ProviderHealthTracker } from "../providers/health.js";
import { SearchIntentDetector } from "../search/intent.js";
import { SearchTraceHistory, createSearchHandler } from "../tools/search.js";
import { createFetchHandler } from "../tools/fetch.js";
import { createKnowledgeHandlers } from "../tools/knowledge.js";
import { createResearchHandler } from "../tools/research.js";
import { TOOL_DEFINITIONS } from "../tools/definitions.js";
import { MemorySchemas } from "../tools/memory.js";
import { textResult, type ToolResult } from "../tools/types.js";
import { launchWithAutoInstall } from "../browser-launcher.js";
import { openGuardedBrowserContext, type BrowserEgressProxy } from "../security/browser-egress-proxy.js";
import { TenantStoreCache, ScopeCache } from "./tenant-stores.js";
import { UsageCounters } from "./usage.js";
import { isValidAdminToken, resolveAdminBind, resolveAdminRateLimit, resolveRateLimits } from "./config.js";
import { startProvisioningServer } from "./provisioning.js";
import { ContentFetcher, type FetchArticle } from "../fetch-module.js";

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

const port = Number(process.env.HOSTED_HTTP_PORT ?? "8080");
const bind = process.env.HOSTED_BIND ?? "0.0.0.0";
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
const readerFallbackUrl = process.env.HOSTED_READER_FALLBACK_URL;
const searchLimiter = createSearchRateLimiter();
const fetchLimiter = createFetchRateLimiter();
const healthTracker = new ProviderHealthTracker();
const traces = new SearchTraceHistory();
const intentDetector = new SearchIntentDetector();
const embeddingProvider = new TransformersEmbeddingProvider(undefined, { loadWaitMs: 0 });
const defaultProviders = (process.env.BRAVE_SEARCH_API_KEY ?? "").trim()
  ? "brave,duckduckgo,marginalia,bing"
  : "duckduckgo,marginalia,bing";
const sharedProviders: SearchProvider[] = buildProviders(
  (process.env.SEARCH_PROVIDERS ?? defaultProviders)
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
);

// Shared guarded browser, launched lazily only when a page needs it (same
// pattern as the local server): Chromium + loopback egress proxy, no
// direct-network fallback.
let browser: Browser | null = null;
let browserContext: BrowserContext | null = null;
let browserContextLaunch: Promise<BrowserContext> | null = null;
let browserLaunch: Promise<Browser> | null = null;
let browserShuttingDown = false;
let browserEgressProxy: BrowserEgressProxy | null = null;
async function getBrowserContext(): Promise<BrowserContext> {
  if (browserShuttingDown) throw new Error("Browser is shutting down");
  if (browserContext) return browserContext;
  browserLaunch ??= launchWithAutoInstall(() =>
    chromium.launch({
      headless: true,
      args: [
        "--disable-quic",
        "--disable-background-networking",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      ],
    }),
  ).finally(() => {
    browserLaunch = null;
  });
  browser = await browserLaunch;
  browserContextLaunch ??= (async () => {
    const launched = await getBrowser();
    const { context, proxy } = await openGuardedBrowserContext(launched, {
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
    });
    if (browserShuttingDown) {
      try {
        await context.close();
      } finally {
        await proxy.close();
      }
      throw new Error("Browser is shutting down");
    }
    browserEgressProxy = proxy;
    browserContext = context;
    return context;
  })().finally(() => {
    browserContextLaunch = null;
  });
  return browserContextLaunch;
}
async function getBrowser(): Promise<Browser> {
  return browser!;
}

// Extractable import is required by the key-pair match check below; the key
// is already process-readable from the PEM file, so this is not a weakening.
const verificationKey = await importSPKI(keyPem, algorithm, { extractable: true }).catch((error: unknown) => {
  console.error(
    `HOSTED_PUBLIC_KEY_FILE is not a valid SPKI public key: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
});

const resolver = new PostgresMembershipResolver({
  connectionString: membershipUrl,
  issuer,
  maxConcurrentLookups: lookupConcurrency,
  lookupTimeoutMs,
});
const sharedDb = openSharedSqlite(appDb);
const embeddingQueue = new KnowledgeEmbeddingQueue();
const storeCache = new TenantStoreCache({ appDbPath: appDb, maxStores: maxTenantStores, db: sharedDb });
const admission = new InMemoryInvocationAdmission(admit, rateLimits ? { rateLimits } : {});
const usage = new UsageCounters();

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

// Context-free in-memory page caches per (tenant, workspace). No RequestContext
// or SQLite handle is ever stored in a cross-request cache; each request gets
// lightweight facades bound to its active RequestContext over `sharedDb`.
const scopePageCaches = new ScopeCache<LRUCache<string, FetchArticle>>({
  maxEntries: maxScopeCaches,
  onClose: (cache) => cache.clear(),
});
const pageCacheFor = (context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
  scopePageCaches.get(
    serializeScopeKey(context.tenantId, context.workspaceId),
    () => new LRUCache<string, FetchArticle>({ max: 100, ttl: 10 * 60 * 1000 }),
  );
const searchCacheFor = (context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
  new SemanticCache(embeddingProvider, new SQLiteVectorStore(appDb, { context, db: sharedDb }), 0.75, intentDetector);
const fetcherFor = (context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
  new ContentFetcher({
    cache: searchCacheFor(context),
    getBrowserContext,
    fetchWaitUntil,
    readerFallbackUrl,
    detectIntent: null,
    pageCache: pageCacheFor(context),
  });

const memoryHandlers = {
  async remember(args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]): Promise<ToolResult> {
    const { text, topic, tags, session } = MemorySchemas.RememberSchema.parse(args);
    const note = storeCache.memoryFor(context).remember(text, { topic, tags, session });
    return textResult(`Remembered (id=${note.id}, topic=${note.topic}, session=${note.session}): ${note.text}`);
  },
  async recall(args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]): Promise<ToolResult> {
    const { query, topic, session, limit = 10 } = MemorySchemas.RecallSchema.parse(args ?? {});
    const mem = storeCache.memoryFor(context);
    const filter = { topic, session, limit };
    const notes = query?.trim() ? mem.search(query, filter) : mem.list(filter);
    const stats = mem.getStats();
    if (notes.length === 0)
      return textResult(`No memory notes matched. (${stats.count} notes stored across ${stats.sessions} sessions)`);
    const lines = notes.map(
      (note, index) =>
        `${index + 1}. [${note.id}] (${note.topic}${note.tags.length ? `, ${note.tags.join(",")}` : ""}) ${note.text}`,
    );
    return textResult(`Session memory (${stats.count} notes total):\n\n${lines.join("\n")}`);
  },
  async forget(args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]): Promise<ToolResult> {
    const { id } = MemorySchemas.ForgetSchema.parse(args);
    const deleted = storeCache.memoryFor(context).delete(id);
    return {
      content: [{ type: "text", text: deleted ? `Deleted note ${id}` : `No note found with id ${id}` }],
      isError: deleted ? undefined : true,
    };
  },
};

// Per-request tool facades: each request creates lightweight handlers bound to
// its own RequestContext over the shared SQLite handle and shared search/browser
// infrastructure, preventing deadline/signal/principal pinning across requests.
const searchToolFor = (context: Parameters<TenantStoreCache["memoryFor"]>[0]) => {
  const cache = searchCacheFor(context);
  const fetcher = fetcherFor(context);
  return createSearchHandler({
    searchLimiter,
    cache: () => cache,
    providers: () => sharedProviders,
    healthTracker: () => healthTracker,
    intentDetector,
    crossLingual: null,
    reranker: null,
    fetchPage: (url: string) => fetcher.fetchPage(url),
    traces,
  });
};
const fetchToolFor = (context: Parameters<TenantStoreCache["memoryFor"]>[0]) => {
  const fetcher = fetcherFor(context);
  return createFetchHandler({
    fetchLimiter,
    fetchContent: (url: string, forceRefresh: boolean) => fetcher.fetchContent(url, forceRefresh),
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
  const embed = (text: string) => embeddingProvider.getEmbedding(text);
  const handlers = createKnowledgeHandlers({
    knowledgeIndex,
    entityGraph,
    embed,
    fetchContent: (url: string, forceRefresh: boolean) => fetcher.fetchContent(url, forceRefresh),
    fetchLimiter,
    allowedDirs: () => [],
  });
  const research = createResearchHandler({
    search: async (innerArgs: unknown) => searchToolFor(context)(innerArgs),
    fetchContent: (url: string, forceRefresh: boolean) => fetcher.fetchContent(url, forceRefresh),
    fetchLimiter,
    knowledgeIndex,
    entityGraph,
    embed,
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
      searchToolFor(context)(args),
  },
  fetch_content: {
    permission: "content:read" as const,
    modes: ["hosted"] as const,
    handler: async (args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
      fetchToolFor(context)(args),
  },
  search_index: {
    permission: "knowledge:read" as const,
    modes: ["hosted"] as const,
    handler: async (args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
      knowledgeFor(context).handlers.search_index(args),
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
      knowledgeFor(context).handlers.ingest_document(args),
  },
  index_url: {
    permission: "knowledge:write" as const,
    modes: ["hosted"] as const,
    handler: async (args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
      knowledgeFor(context).handlers.index_url(args),
  },
  research: {
    permission: "knowledge:write" as const,
    modes: ["hosted"] as const,
    handler: async (args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]) =>
      knowledgeFor(context).research(args),
  },
  server_status: {
    permission: "status:read" as const,
    modes: ["hosted"] as const,
    handler: async (_args: unknown, context: Parameters<TenantStoreCache["memoryFor"]>[0]) => hostedStatus(context),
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

const server = createServer(
  createHostedHttpAuthHandler({
    authorization: {
      issuer,
      audience,
      algorithm: algorithm as "ES256" | "RS256" | "EdDSA",
      verificationKey,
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
    ],
    requestTimeoutMs: Number(process.env.HOSTED_REQUEST_TIMEOUT_MS ?? "30000"),
    onAuthorized: async (req, res, context) => {
      const mcp = new McpServer(
        { name: "search-memory-hosted", version: process.env.npm_package_version ?? "hosted" },
        { capabilities: { tools: {} } },
      );
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOL_DEFINITIONS }));
      mcp.setRequestHandler(CallToolRequestSchema, async (request) => {
        // Mirror the local dispatcher UX: dispatcher rejections are tool errors
        // with the rejection code visible, not transport-level internal errors.
        const tool = request.params.name;
        try {
          const result = await dispatcher.call(tool, request.params.arguments, context);
          usage.record(context.tenantId, context.workspaceId, tool, true);
          return result;
        } catch (error) {
          usage.record(context.tenantId, context.workspaceId, tool, false);
          const code = error instanceof InvocationError ? error.code : "internal_error";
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
const shuttingDown = async () => {
  console.error("Hosted MCP server shutting down...");
  browserShuttingDown = true;
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    await browserContextLaunch;
  } catch {
    /* in-flight launch failed */
  }
  try {
    await browserLaunch;
  } catch {
    /* in-flight launch failed */
  }
  if (browserContext) {
    try {
      await browserContext.close();
    } catch {
      /* already closed */
    }
    browserContext = null;
  }
  if (browserEgressProxy) {
    try {
      await browserEgressProxy.close();
    } catch (error) {
      console.error("Error stopping browser egress proxy:", error);
    }
    browserEgressProxy = null;
  }
  if (browser) {
    try {
      await browser.close();
    } catch {
      /* already closed */
    }
    browser = null;
  }
  clearInterval(cleanupTimer);
  scopePageCaches.closeAll();
  try {
    await embeddingQueue.flush();
  } catch {
    /* pending embeddings failed */
  }
  for (const hook of shuttingDownHooks.splice(0)) {
    try {
      await hook();
    } catch {
      /* already closed */
    }
  }
  await resolver.close();
  storeCache.close();
  closeSharedSqlite(sharedDb);
  process.exit(0);
};
process.on("SIGINT", () => {
  void shuttingDown();
});
process.on("SIGTERM", () => {
  void shuttingDown();
});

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

// Provisioning surface (Faz C, ADR-0006): a separate admin port with operator
// token auth; disabled entirely when HOSTED_ADMIN_PORT is unset. The admin API
// never accepts user JWTs and connects with the operator DSN (DML role).
const adminPort = process.env.HOSTED_ADMIN_PORT ? Number(process.env.HOSTED_ADMIN_PORT) : null;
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
    .setProtectedHeader({ alg: algorithm, typ: "JWT" })
    .setIssuedAt()
    .setIssuer("keypair-probe")
    .setExpirationTime("5m")
    .sign(tokenPrivateKey);
  try {
    await jwtVerify(probe, verificationKey, { issuer: "keypair-probe", algorithms: [algorithm] });
  } catch {
    console.error("HOSTED_TOKEN_PRIVATE_KEY_FILE does not match HOSTED_PUBLIC_KEY_FILE.");
    process.exit(1);
  }
  const provisioning = await startProvisioningServer({
    adminPort,
    adminToken,
    operatorDatabaseUrl: adminDatabaseUrl,
    issuer,
    audience,
    tokenPrivateKey,
    tokenAlgorithm: algorithm as "ES256" | "RS256" | "EdDSA",
    bind: adminBind,
    hostedEnabledTools: Object.keys(hostedHandlers).length,
    usageSnapshot: () => usage.snapshot(),
    rateLimit: adminRateLimit,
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
