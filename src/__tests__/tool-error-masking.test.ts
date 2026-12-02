import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryHandlers } from "../tools/memory.js";
import { createKnowledgeHandlers } from "../tools/knowledge.js";
import { WebSearchServer } from "../index.js";
import type { SessionMemory } from "../memory/session-memory.js";
import type { KnowledgeIndex } from "../knowledge/index-store.js";
import type { EntityGraph } from "../graph/entity-graph.js";
import type { TokenBucket } from "../rate-limiter.js";
import type { FetchContentResult } from "../fetch-module.js";

const limiter = { tryConsume: () => ({ allowed: true, retryAfterMs: 0 }) } as unknown as TokenBucket;

function knowledgeDeps(overrides: {
  ingest?: () => never;
  fetchContent?: () => Promise<FetchContentResult>;
  allowedDirs?: () => string[];
}) {
  return {
    knowledgeIndex: {
      ingest:
        overrides.ingest ??
        (() => {
          throw new Error("database or disk is full");
        }),
    } as unknown as KnowledgeIndex,
    entityGraph: { indexDocument: () => 0 } as unknown as EntityGraph,
    embed: async () => [] as number[],
    fetchContent:
      overrides.fetchContent ?? (async () => ({ kind: "error", reason: "fetch_failed" }) as FetchContentResult),
    fetchLimiter: limiter,
    validateUrl: async () => ({ ok: true }),
    allowedDirs: overrides.allowedDirs,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("tool error masking", () => {
  it("remember maps store failures to a stable code and logs details server-side", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const sessionMemory = {
      remember: () => {
        throw new Error("SQLITE_CONSTRAINT: UNIQUE constraint failed: session_notes.id");
      },
    } as unknown as SessionMemory;
    const handlers = createMemoryHandlers({ sessionMemory });

    const result = await handlers.remember({ text: "a note" });
    expect(result.isError).toBe(true);
    const text = result.content[0].text;
    expect(text).toContain("remember_failed");
    expect(text).not.toContain("SQLITE_CONSTRAINT");
    expect(log).toHaveBeenCalled();
  });

  it("remember keeps Zod validation messages verbose", async () => {
    const sessionMemory = { remember: vi.fn() } as unknown as SessionMemory;
    const handlers = createMemoryHandlers({ sessionMemory });

    const result = await handlers.remember({ text: "" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).not.toContain("remember_failed");
  });

  it("ingest_document maps store failures to ingest_failed without internals", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const handlers = createKnowledgeHandlers(knowledgeDeps({}));

    const result = await handlers.ingest_document({ content: "hello world" });
    expect(result.isError).toBe(true);
    const text = result.content[0].text;
    expect(text).toContain("ingest_failed");
    expect(text).not.toContain("disk is full");
    expect(log).toHaveBeenCalled();
  });

  it("index_url maps ingest failures to index_failed without internals", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const handlers = createKnowledgeHandlers(
      knowledgeDeps({
        fetchContent: async () => ({
          kind: "content",
          text: "# page",
          source: "http",
          fetchedAt: new Date().toISOString(),
        }),
      }),
    );

    const result = await handlers.index_url({ url: "https://example.com/page" });
    expect(result.isError).toBe(true);
    const text = result.content[0].text;
    expect(text).toContain("index_failed");
    expect(text).not.toContain("disk is full");
    expect(log).toHaveBeenCalled();
  });

  it("ingest_document keeps LocalFileError guidance readable", async () => {
    const handlers = createKnowledgeHandlers(knowledgeDeps({ allowedDirs: () => [] }));

    const result = await handlers.ingest_document({ path: "C:/somewhere/notes.md" });
    expect(result.isError).toBe(true);
    const text = result.content[0].text;
    expect(text).toContain("INGEST_ALLOWED_DIRS");
    expect(text).not.toContain("ingest_failed");
  });

  it("the local dispatcher masks unexpected errors like the hosted one", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const server = Object.create(WebSearchServer.prototype) as WebSearchServer;
    (server as unknown as Record<string, unknown>).dispatcher = {
      call: async () => {
        throw new Error("SQLITE_ERROR: no such table: session_notes");
      },
    };

    const result = await server.callTool("remember", {}, {});
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("internal_error");
    expect(result.content[0].text).not.toContain("SQLITE_ERROR");
    expect(log).toHaveBeenCalled();
  });
});
