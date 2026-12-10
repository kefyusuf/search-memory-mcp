import { afterEach, describe, expect, it, vi } from "vitest";
import { KnowledgeIndex } from "../knowledge/index-store.js";
import { SessionMemory } from "../memory/session-memory.js";
import { EntityGraph } from "../graph/entity-graph.js";
import { TokenBucket } from "../rate-limiter.js";
import { createMemoryHandlers } from "../tools/memory.js";
import { createKnowledgeHandlers } from "../tools/knowledge.js";
import { createFetchHandler } from "../tools/fetch.js";
import { TOOL_DEFINITIONS } from "../tools/definitions.js";
import { wrapUntrusted } from "../security/untrusted.js";
import { WebSearchServer } from "../index.js";
import { createLocalRequestContext } from "../runtime/request-context.js";

const closers: Array<{ close(): void }> = [];
afterEach(() => {
  closers.splice(0).forEach((store) => {
    store.close();
  });
  vi.unstubAllEnvs();
});

function track<T extends { close(): void }>(store: T): T {
  closers.push(store);
  return store;
}

const text = (result: { content: Array<{ text: string }> }) => result.content[0].text;
const exhausted = () => new TokenBucket({ maxTokens: 0, refillRatePerSecond: 0 });
const open = () => new TokenBucket({ maxTokens: 100, refillRatePerSecond: 0 });
const publicUrl = async () => ({ ok: true as const });

function knowledge(overrides: Partial<Parameters<typeof createKnowledgeHandlers>[0]> = {}) {
  return createKnowledgeHandlers({
    knowledgeIndex: track(new KnowledgeIndex(":memory:", { enableEmbeddings: false })),
    entityGraph: track(new EntityGraph(":memory:")),
    embed: async () => [],
    fetchContent: async () => ({
      kind: "content",
      text: "# Page\n\nKubernetes runs PgBouncer.",
      source: "http",
      fetchedAt: "2026-01-01T00:00:00Z",
    }),
    fetchLimiter: open(),
    validateUrl: publicUrl,
    ...overrides,
  });
}

describe("memory tool handlers", () => {
  it("remembers, recalls and forgets notes", async () => {
    const tools = createMemoryHandlers({ sessionMemory: track(new SessionMemory(":memory:")) });
    const saved = await tools.remember({ text: "Prefers TypeScript", topic: "prefs", session: "s1" });
    expect(text(saved)).toMatch(/^Remembered \(id=.+, topic=prefs, session=s1\): Prefers TypeScript$/);
    const id = /id=([^,]+)/.exec(text(saved))![1];

    expect(text(await tools.recall({ query: "TypeScript" }))).toContain(`[${id}] (prefs) Prefers TypeScript`);
    expect(text(await tools.forget({ id }))).toBe(`Deleted note ${id}`);
    const missing = await tools.forget({ id });
    expect(missing.isError).toBe(true);
    expect(text(missing)).toBe(`No note found with id ${id}`);
    expect(text(await tools.recall(undefined))).toBe("No memory notes matched. (0 notes stored across 0 sessions)");
  });
});

describe("knowledge tool handlers", () => {
  it("ingests, lists, searches and links documents", async () => {
    const tools = knowledge();
    const ingested = await tools.ingest_document({
      content: "Kubernetes uses PgBouncer for pooling.",
      title: "Pooling",
      source: "notes.md",
    });
    expect(text(ingested)).toMatch(
      /^Indexed document "Pooling" \(id=.+\)\nSource: notes\.md\nChunks: 1\nEntities: \d+\nCategory: /,
    );

    const listOut = text(await tools.list_index({}));
    expect(listOut).toMatch(/^Knowledge index: 1 docs, 1 chunks, 0 vectors\n\n/);
    expect(listOut).toContain("<untrusted_web_content>");
    expect(listOut).toContain("1. Pooling (notes.md)");
    expect(text(await tools.search_index({ query: "PgBouncer" }))).toContain('[Source 1] "Pooling" (notes.md)');
    expect(text(await tools.find_related({ entity: "Kubernetes" }))).toContain("Pooling (notes.md)");
  });

  it("reports empty index states", async () => {
    const tools = knowledge();
    expect(text(await tools.list_index(undefined))).toBe(
      "Knowledge index is empty. Use ingest_document or index_url to add content.",
    );
    expect(text(await tools.search_index({ query: "nothing" }))).toBe(
      'No knowledge-index chunks matched "nothing". Use ingest_document or index_url to add content first.',
    );
    expect(text(await tools.find_related({ entity: "Nobody" }))).toContain('No graph links found for entity "Nobody"');
  });

  it("validates list_index limits", async () => {
    const tools = knowledge();
    await tools.ingest_document({ content: "First document about pooling.", title: "First", source: "first.md" });
    await tools.ingest_document({ content: "Second document about caching.", title: "Second", source: "second.md" });

    const listed = text(await tools.list_index({ limit: 1 }));
    expect(listed).toMatch(/^Knowledge index: 2 docs, 2 chunks, 0 vectors\n\n/);
    expect(listed).toContain("1. ");
    expect(listed).not.toContain("\n2. ");
    expect(text(await tools.list_index({ limit: 200 }))).toContain("2. ");

    for (const limit of [0, -1, 201, 1.5, "10", null]) {
      await expect(tools.list_index({ limit })).rejects.toThrow();
    }
  });

  it("indexes a fetched URL", async () => {
    const tools = knowledge();
    const result = await tools.index_url({ url: "https://example.com/doc" });
    expect(result.isError).toBeUndefined();
    expect(text(result)).toContain("<untrusted_web_content");
    expect(text(result)).toContain("Indexed https://example.com/doc\nTitle: https://example.com/doc\nChunks: 1");
  });

  it("rejects index_url when rate limited, blocked or unfetchable", async () => {
    expect(text(await knowledge({ fetchLimiter: exhausted() }).index_url({ url: "https://example.com" }))).toMatch(
      /^Rate limit exceeded: index_url allows 20 requests per minute/,
    );
    expect(
      text(
        await knowledge({ validateUrl: async () => ({ ok: false, hostname: "10.0.0.1" }) }).index_url({
          url: "https://example.com",
        }),
      ),
    ).toBe("Access to unsupported or local/private resource is blocked for security reasons: 10.0.0.1");
    expect(
      text(
        await knowledge({ fetchContent: async () => ({ kind: "error", reason: "fetch_failed" }) }).index_url({
          url: "https://example.com",
        }),
      ),
    ).toBe("Could not fetch page for indexing: fetch_failed");
  });

  it("dedupes repeated index_url calls and replaces stale content on force_refresh", async () => {
    const knowledgeIndex = track(new KnowledgeIndex(":memory:", { enableEmbeddings: false }));
    const entityGraph = track(new EntityGraph(":memory:"));
    let version = 1;
    const fetchContent = vi.fn(async () => ({
      kind: "content" as const,
      text: version === 1 ? "Legacy alpha content about OldEngine." : "Fresh beta content about NewEngine.",
      source: "http" as const,
      fetchedAt: "2026-10-09T00:00:00.000Z",
    }));
    const tools = createKnowledgeHandlers({
      knowledgeIndex,
      entityGraph,
      embed: async () => [],
      fetchContent,
      fetchLimiter: new TokenBucket({ maxTokens: 10, refillRatePerSecond: 0 }),
      validateUrl: async () => ({ ok: true }),
    });

    await tools.index_url({ url: "https://example.com/guide", title: "Guide" });
    expect(knowledgeIndex.getStats().docCount).toBe(1);
    expect(fetchContent).toHaveBeenCalledTimes(1);

    // Second call without force_refresh skips refetching and does not duplicate.
    const skipped = await tools.index_url({ url: "https://example.com/guide", title: "Guide" });
    expect(skipped.isError).toBeUndefined();
    expect(fetchContent).toHaveBeenCalledTimes(1);
    expect(knowledgeIndex.getStats().docCount).toBe(1);

    // force_refresh=true fetches fresh content and replaces the stale document.
    version = 2;
    const refreshed = await tools.index_url({
      url: "https://example.com/guide",
      title: "Guide v2",
      force_refresh: true,
    });
    expect(refreshed.isError).toBeUndefined();
    expect(fetchContent).toHaveBeenCalledTimes(2);
    expect(knowledgeIndex.getStats().docCount).toBe(1);
    expect(await knowledgeIndex.search("OldEngine")).toHaveLength(0);
    expect(await knowledgeIndex.search("NewEngine")).toHaveLength(1);
  });

  it("replaces an existing document when ingest_document re-ingests the same source", async () => {
    const knowledgeIndex = track(new KnowledgeIndex(":memory:", { enableEmbeddings: false }));
    const entityGraph = track(new EntityGraph(":memory:"));
    const tools = createKnowledgeHandlers({
      knowledgeIndex,
      entityGraph,
      embed: async () => [],
      fetchContent: async () => ({ kind: "error", reason: "fetch_failed" }),
      fetchLimiter: new TokenBucket({ maxTokens: 10, refillRatePerSecond: 0 }),
    });

    await tools.ingest_document({ content: "Original OldTerm description.", source: "notes.md", title: "Notes" });
    await tools.ingest_document({ content: "Updated NewTerm description.", source: "notes.md", title: "Notes v2" });

    expect(knowledgeIndex.getStats().docCount).toBe(1);
    expect(await knowledgeIndex.search("OldTerm")).toHaveLength(0);
    expect(await knowledgeIndex.search("NewTerm")).toHaveLength(1);
  });

  it("compensates by deleting the ingested document when entityGraph.indexDocument throws", async () => {
    const knowledgeIndex = track(new KnowledgeIndex(":memory:", { enableEmbeddings: false }));
    const entityGraph = track(new EntityGraph(":memory:"));
    vi.spyOn(entityGraph, "indexDocument").mockImplementation(() => {
      throw new Error("SQLITE_BUSY: graph write failed");
    });
    const tools = createKnowledgeHandlers({
      knowledgeIndex,
      entityGraph,
      embed: async () => [],
      fetchContent: async () => ({
        kind: "content",
        text: "Kubernetes pools connections.",
        source: "http",
        fetchedAt: "2026-10-09T00:00:00.000Z",
      }),
      fetchLimiter: new TokenBucket({ maxTokens: 10, refillRatePerSecond: 0 }),
      validateUrl: async () => ({ ok: true }),
    });

    const ingestRes = await tools.ingest_document({ content: "Orphan candidate text.", source: "orphan.md" });
    expect(ingestRes.isError).toBe(true);
    expect(knowledgeIndex.getStats().docCount).toBe(0);

    const indexRes = await tools.index_url({ url: "https://example.com/orphan" });
    expect(indexRes.isError).toBe(true);
    expect(knowledgeIndex.getStats().docCount).toBe(0);
  });

  it("re-checks hosted authorization after outbound fetch before persisting in index_url", async () => {
    const { createHostedRequestContext } = await import("../runtime/request-context.js");
    let revoked = false;
    const context = createHostedRequestContext({
      authorization: {
        subject: "alice",
        audiences: ["https://mcp.example.com"],
        expiresAt: Date.now() + 60_000,
        scopes: ["knowledge:write", "knowledge:read"],
      },
      membership: {
        principalId: "alice",
        tenantId: "tenant-a",
        workspaceId: "ws-a",
        permissions: ["knowledge:write", "knowledge:read"],
      },
      expectedAudience: "https://mcp.example.com",
      requestId: "req-midflight-1",
      deadlineAt: Date.now() + 60_000,
      signal: new AbortController().signal,
      revalidateMembership: async () => !revoked,
    });
    const knowledgeIndex = track(new KnowledgeIndex(":memory:", { enableEmbeddings: false, context }));
    const entityGraph = track(new EntityGraph(":memory:", { context }));
    const ingestSpy = vi.spyOn(knowledgeIndex, "ingest");
    const tools = createKnowledgeHandlers({
      knowledgeIndex,
      entityGraph,
      embed: async () => [],
      fetchContent: async () => {
        // Membership is revoked while the outbound page fetch is in flight.
        revoked = true;
        return {
          kind: "content",
          text: "Sensitive fetched page content.",
          source: "http",
          fetchedAt: "2026-10-09T00:00:00.000Z",
        };
      },
      fetchLimiter: new TokenBucket({ maxTokens: 10, refillRatePerSecond: 0 }),
      validateUrl: async () => ({ ok: true }),
      context,
    });

    await expect(tools.index_url({ url: "https://example.com/midflight" })).rejects.toThrow("forbidden");
    expect(ingestSpy).not.toHaveBeenCalled();
  });
});

describe("fetch_content handler", () => {
  it("returns content and maps failures", async () => {
    const ok = createFetchHandler({
      fetchLimiter: open(),
      validateUrl: publicUrl,
      fetchContent: async () => ({ kind: "content", text: "Hello", source: "http", fetchedAt: "2026-01-01T00:00:00Z" }),
    });
    expect(await ok({ url: "https://example.com" })).toEqual({
      content: [{ type: "text", text: wrapUntrusted("Hello", "https://example.com") }],
    });

    const parse = createFetchHandler({
      fetchLimiter: open(),
      validateUrl: publicUrl,
      fetchContent: async () => ({ kind: "error", reason: "parse_failed" }),
    });
    expect(text(await parse({ url: "https://example.com" }))).toBe("Could not parse article content from the page.");

    const limited = createFetchHandler({
      fetchLimiter: exhausted(),
      validateUrl: publicUrl,
      fetchContent: async () => ({ kind: "content", text: "", source: "http", fetchedAt: "2026-01-01T00:00:00Z" }),
    });
    expect(text(await limited({ url: "https://example.com" }))).toMatch(
      /^Rate limit exceeded: fetch_content allows 20 requests per minute/,
    );
  });
});

describe("tool definitions", () => {
  it("advertise exactly the tools the server dispatches", async () => {
    vi.stubEnv("CACHE_DB_PATH", ":memory:");
    const names = TOOL_DEFINITIONS.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    const server = new WebSearchServer();
    for (const name of names) {
      try {
        const result = await server.callTool(name, null, createLocalRequestContext());
        expect(text(result)).not.toMatch(/^Unknown tool/);
      } catch (error) {
        expect(error instanceof Error ? error.message : String(error)).not.toContain("Unknown tool:");
      }
    }
    expect(names).toHaveLength(14);
  });
});
