import { readFileSync } from "node:fs";
import { ErrorCode, ListToolsResultSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { TransformersEmbeddingProvider } from "../cache/embedding.js";
import { SemanticCache } from "../cache/semantic-cache.js";
import { SQLiteVectorStore } from "../cache/sqlite-store.js";
import { ContentFetcher } from "../fetch-module.js";
import { EntityGraph } from "../graph/entity-graph.js";
import { WebSearchServer } from "../index.js";
import { KnowledgeIndex } from "../knowledge/index-store.js";
import { SessionMemory } from "../memory/session-memory.js";
import type { SearchProvider } from "../providers/base.js";
import { ProviderHealthTracker } from "../providers/health.js";
import { TokenBucket } from "../rate-limiter.js";
import { createLocalRequestContext, InvocationError } from "../runtime/request-context.js";
import { executeProviderSearch } from "../search/executor.js";
import { TOOL_DEFINITIONS } from "../tools/definitions.js";
import { createKnowledgeHandlers } from "../tools/knowledge.js";
import { createMemoryHandlers } from "../tools/memory.js";
import { createResearchHandler } from "../tools/research.js";
import { textResult } from "../tools/types.js";

const LOCALE = { acceptLanguage: "en-US,en;q=0.9", market: "en-US" };

describe("#178 MCP protocol compliance, cancellation, and schema unification", () => {
  beforeEach(() => {
    vi.stubEnv("CACHE_DB_PATH", ":memory:");
    vi.stubEnv("NODE_ENV", "test");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe("AbortSignal propagation and local deadline", () => {
    it("aborts in-flight provider search without trying fallbacks or poisoning health", async () => {
      const controller = new AbortController();
      const health = new ProviderHealthTracker();
      let receivedSignal: AbortSignal | undefined;
      let fallbackCalled = false;

      const slowProvider: SearchProvider = {
        name: "slow",
        execute: (_query, _locale, signal) => {
          receivedSignal = signal;
          return new Promise((_resolve, reject) => {
            signal?.addEventListener(
              "abort",
              () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
              { once: true },
            );
          });
        },
      };
      const fallbackProvider: SearchProvider = {
        name: "fallback",
        execute: async () => {
          fallbackCalled = true;
          return [{ title: "T", url: "https://example.com", snippet: "S", source: "fallback" }];
        },
      };

      const pending = executeProviderSearch({
        providers: [slowProvider, fallbackProvider],
        query: "cancellation test",
        locale: LOCALE,
        strategy: "fallback",
        healthTracker: health,
        signal: controller.signal,
      });

      controller.abort();
      await expect(pending).rejects.toThrow();
      expect(receivedSignal).toBe(controller.signal);
      expect(fallbackCalled).toBe(false);
      // Client cancellation must not penalize provider health.
      expect(health.getSnapshot("slow").recentFailures).toBe(0);
    });

    it("evicts queued embedding waiters immediately when AbortSignal aborts", async () => {
      const provider = new TransformersEmbeddingProvider("test-model", {
        maxConcurrentInferences: 1,
        maxQueuedInferences: 4,
      });
      let releaseFirst!: () => void;
      const firstRunning = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let callCount = 0;
      const fakeExtractor = async () => {
        callCount += 1;
        if (callCount === 1) await firstRunning;
        return { data: new Float32Array([1, 0, 0]) };
      };
      (provider as unknown as { extractorLoading: Promise<unknown>; extractorReady: boolean }).extractorLoading =
        Promise.resolve(fakeExtractor);
      (provider as unknown as { extractorReady: boolean }).extractorReady = true;

      const first = provider.getEmbedding("first");
      const abortController = new AbortController();
      const queued = provider.getEmbedding("second", { signal: abortController.signal });

      abortController.abort();
      await expect(queued).rejects.toThrow(InvocationError);

      // A third request should still succeed once the first completes, proving no leaked slot.
      const third = provider.getEmbedding("third");
      releaseFirst();
      await expect(first).resolves.toEqual([1, 0, 0]);
      await expect(third).resolves.toEqual([1, 0, 0]);
      expect(callCount).toBe(2);
    });

    it("closes active Playwright page and skips reader fallback when ContentFetcher is aborted", async () => {
      const store = new SQLiteVectorStore(":memory:");
      const fakeEmbed = { getEmbedding: async () => [], isAvailable: () => false };
      const cache = new SemanticCache(fakeEmbed, store);

      let pageClosed = false;
      let rejectGoto!: (err: Error) => void;
      const fakePage = {
        route: async () => {},
        goto: () =>
          new Promise((_resolve, reject) => {
            rejectGoto = reject;
          }),
        close: async () => {
          pageClosed = true;
          rejectGoto?.(new Error("Target closed"));
        },
        context: () => fakeContext,
      };
      const fakeCdp = {
        send: async (method: string) =>
          method === "Page.getFrameTree" ? { frameTree: { frame: { id: "main-frame" } } } : {},
        on: () => {},
        off: () => {},
        detach: async () => {},
      };
      const fakeContext = {
        newPage: async () => fakePage,
        newCDPSession: async () => fakeCdp,
      };
      let released = false;
      const fetcher = new ContentFetcher({
        cache,
        acquireBrowserContext: async () => ({
          context: fakeContext as never,
          release: async () => {
            released = true;
          },
        }),
        fetchWaitUntil: "domcontentloaded",
        forcePlaywright: () => true,
        readerFallbackUrl: "https://reader.example.com/",
      });
      vi.spyOn(
        fetcher as unknown as { isFetchUrlAllowed: () => Promise<boolean> },
        "isFetchUrlAllowed",
      ).mockResolvedValue(true);

      const controller = new AbortController();
      const pending = fetcher.fetchContent("https://example.com/slow", true, controller.signal);
      // Let navigation start
      await new Promise((resolve) => setTimeout(resolve, 20));
      controller.abort();

      await expect(pending).rejects.toThrow(InvocationError);
      expect(pageClosed).toBe(true);
      expect(released).toBe(true);
      store.close();
    });

    it("stops research source-fetching loop immediately when AbortSignal aborts", async () => {
      const knowledgeIndex = new KnowledgeIndex(":memory:", { enableEmbeddings: false });
      const entityGraph = new EntityGraph(":memory:");
      const controller = new AbortController();
      let fetchedUrls = 0;

      const research = createResearchHandler({
        search: async () =>
          textResult("ok", {
            results: [
              { title: "One", url: "https://example.com/1" },
              { title: "Two", url: "https://example.com/2" },
            ],
          }),
        fetchContent: async (url) => {
          fetchedUrls += 1;
          controller.abort();
          return { kind: "content", text: `Body for ${url}`, source: "http", fetchedAt: "2026-01-01T00:00:00Z" };
        },
        fetchLimiter: new TokenBucket({ maxTokens: 10, refillRatePerSecond: 10 }),
        knowledgeIndex,
        entityGraph,
        embed: async () => [],
      });

      await expect(research({ query: "abort loop test", max_sources: 2 }, controller.signal)).rejects.toThrow(
        InvocationError,
      );
      expect(fetchedUrls).toBe(1);
      knowledgeIndex.close();
      entityGraph.close();
    });

    it("supports configuring the local stdio deadline via MCP_LOCAL_REQUEST_TIMEOUT_MS", () => {
      const defaultCtx = createLocalRequestContext();
      expect(defaultCtx.deadlineAt - Date.now()).toBeGreaterThan(60_000);

      vi.stubEnv("MCP_LOCAL_REQUEST_TIMEOUT_MS", "15000");
      const shortCtx = createLocalRequestContext();
      const remaining = shortCtx.deadlineAt - Date.now();
      expect(remaining).toBeGreaterThan(10_000);
      expect(remaining).toBeLessThanOrEqual(15_500);

      vi.stubEnv("MCP_LOCAL_REQUEST_TIMEOUT_MS", "0");
      const unlimitedCtx = createLocalRequestContext();
      expect(unlimitedCtx.deadlineAt).toBe(Number.MAX_SAFE_INTEGER);
    });
  });

  describe("JSON-RPC -32602 protocol error separation", () => {
    it("throws McpError(InvalidParams) for unknown tools and Zod validation errors on WebSearchServer", async () => {
      const server = new WebSearchServer();

      await expect(server.callTool("missing_tool", {}, createLocalRequestContext())).rejects.toMatchObject({
        code: ErrorCode.InvalidParams,
      });
      await expect(server.callTool("missing_tool", {}, createLocalRequestContext())).rejects.toBeInstanceOf(McpError);

      await expect(server.callTool("web_search", { query: "" }, createLocalRequestContext())).rejects.toMatchObject({
        code: ErrorCode.InvalidParams,
      });
      await expect(server.callTool("remember", { text: "" }, createLocalRequestContext())).rejects.toMatchObject({
        code: ErrorCode.InvalidParams,
      });
      await expect(server.callTool("ingest_document", {}, createLocalRequestContext())).rejects.toMatchObject({
        code: ErrorCode.InvalidParams,
      });
    });

    it("lets ZodError propagate out of remember and ingest_document handlers instead of catching internally", async () => {
      const mem = new SessionMemory(":memory:");
      const memoryHandlers = createMemoryHandlers({ sessionMemory: mem });
      await expect(memoryHandlers.remember({ text: "" })).rejects.toBeInstanceOf(z.ZodError);
      mem.close();

      const knowledgeIndex = new KnowledgeIndex(":memory:", { enableEmbeddings: false });
      const entityGraph = new EntityGraph(":memory:");
      const knowledgeHandlers = createKnowledgeHandlers({
        knowledgeIndex,
        entityGraph,
        embed: async () => [],
        fetchContent: async () => ({ kind: "error", reason: "fetch_failed" }),
        fetchLimiter: new TokenBucket({ maxTokens: 10, refillRatePerSecond: 10 }),
      });
      await expect(knowledgeHandlers.ingest_document({})).rejects.toBeInstanceOf(z.ZodError);
      knowledgeIndex.close();
      entityGraph.close();
    });
  });

  describe("Unified Zod-derived JSON Schemas, top-level titles, and outputSchema", () => {
    it("exposes top-level title, accurate Zod constraints, and outputSchema on programmatic tools", () => {
      const parsed = ListToolsResultSchema.parse({ tools: TOOL_DEFINITIONS });
      const byName = new Map(parsed.tools.map((tool) => [tool.name, tool]));

      for (const tool of parsed.tools) {
        expect(tool.title, `${tool.name} top-level title`).toEqual(expect.any(String));
        expect(tool.title?.trim().length, `${tool.name} non-empty title`).toBeGreaterThan(0);
      }

      const webSearch = byName.get("web_search")!;
      const wsProps = webSearch.inputSchema.properties as Record<string, Record<string, unknown>>;
      expect(wsProps.max_results.minimum).toBe(1);
      expect(wsProps.max_results.maximum).toBe(10);
      expect(wsProps.from_date.pattern).toBe("^\\d{4}-\\d{2}-\\d{2}$");
      expect(wsProps.to_date.pattern).toBe("^\\d{4}-\\d{2}-\\d{2}$");

      const fetchTool = byName.get("fetch_content")!;
      const fetchProps = fetchTool.inputSchema.properties as Record<string, Record<string, unknown>>;
      expect(fetchProps.url.format).toBe("uri");
      expect(fetchProps.url.description).toEqual(expect.any(String));
      expect(fetchProps.force_refresh.description).toEqual(expect.any(String));

      const indexUrl = byName.get("index_url")!;
      const indexUrlProps = indexUrl.inputSchema.properties as Record<string, Record<string, unknown>>;
      expect(indexUrlProps.url.format).toBe("uri");

      const ingest = byName.get("ingest_document")!;
      expect((ingest.inputSchema as Record<string, unknown>).oneOf).toEqual([
        { required: ["content"], not: { required: ["path"] } },
        { required: ["path"], not: { required: ["content"] } },
      ]);

      for (const name of [
        "remember",
        "recall",
        "forget",
        "list_index",
        "find_related",
        "ingest_document",
        "index_url",
      ]) {
        expect(byName.get(name)?.outputSchema, `${name} outputSchema`).toBeDefined();
      }
    });

    it("returns structuredContent from remember, recall, forget, ingest_document, list_index, find_related, and index_url", async () => {
      const server = new WebSearchServer();
      const ctx = () => createLocalRequestContext();

      const remembered = await server.callTool("remember", { text: "Structured note", topic: "mcp" }, ctx());
      expect(remembered.structuredContent).toMatchObject({
        id: expect.any(String),
        text: "Structured note",
        topic: "mcp",
      });
      const noteId = String(remembered.structuredContent?.id);

      const recalled = await server.callTool("recall", { topic: "mcp" }, ctx());
      expect(recalled.structuredContent).toMatchObject({
        totalCount: 1,
        notes: [expect.objectContaining({ id: noteId, text: "Structured note" })],
      });

      const forgotten = await server.callTool("forget", { id: noteId }, ctx());
      expect(forgotten.structuredContent).toMatchObject({ id: noteId, deleted: true });

      const ingested = await server.callTool(
        "ingest_document",
        {
          content: "Kubernetes and PgBouncer work together for PostgreSQL pooling.",
          title: "K8s Pooling",
          source: "https://example.com/k8s",
        },
        ctx(),
      );
      expect(ingested.structuredContent).toMatchObject({
        id: expect.any(String),
        title: "K8s Pooling",
        source: "https://example.com/k8s",
        chunkCount: expect.any(Number),
        entityCount: expect.any(Number),
      });

      const listed = await server.callTool("list_index", {}, ctx());
      expect(listed.structuredContent).toMatchObject({
        docCount: 1,
        documents: [expect.objectContaining({ title: "K8s Pooling", source: "https://example.com/k8s" })],
      });

      const related = await server.callTool("find_related", { entity: "Kubernetes" }, ctx());
      expect(related.structuredContent).toMatchObject({
        entity: "Kubernetes",
        documents: expect.any(Array),
        relatedEntities: expect.any(Array),
      });
    });
  });

  describe("Protocol test currency and TypeScript hygiene", () => {
    it("negotiates MCP protocolVersion 2025-11-25 in scripts/smoke-mcp.mjs", () => {
      const smoke = readFileSync("scripts/smoke-mcp.mjs", "utf8");
      expect(smoke).toContain('protocolVersion: "2025-11-25"');
      expect(smoke).not.toContain('protocolVersion: "2024-11-05"');
    });

    it("breaks the intent.ts <-> heuristics.ts circular import and enables strict TS flags", () => {
      const heuristics = readFileSync("src/search/heuristics.ts", "utf8");
      expect(heuristics).not.toMatch(/from\s+["']\.\/intent\.js["']/);

      const tsconfig = JSON.parse(readFileSync("tsconfig.json", "utf8")) as {
        compilerOptions: Record<string, unknown>;
      };
      expect(tsconfig.compilerOptions.verbatimModuleSyntax).toBe(true);
      expect(tsconfig.compilerOptions.isolatedModules).toBe(true);
      expect(tsconfig.compilerOptions.noFallthroughCasesInSwitch).toBe(true);
    });
  });
});
