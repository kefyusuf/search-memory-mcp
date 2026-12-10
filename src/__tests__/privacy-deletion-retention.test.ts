import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SQLiteVectorStore } from "../cache/sqlite-store.js";
import { EntityGraph } from "../graph/entity-graph.js";
import { WebSearchServer } from "../index.js";
import { KnowledgeIndex } from "../knowledge/index-store.js";
import { SessionMemory } from "../memory/session-memory.js";
import { createHostedRequestContext, createLocalRequestContext, PERMISSIONS } from "../runtime/request-context.js";
import { openSharedSqlite, purgeTenantWorkspaceData } from "../storage/sqlite-handle.js";
import { TOOL_DEFINITIONS } from "../tools/definitions.js";

function hostedContext(tenantId: string, workspaceId: string) {
  return createHostedRequestContext({
    authorization: {
      subject: `user-${tenantId}`,
      audiences: ["https://mcp.example/mcp"],
      expiresAt: Date.now() + 60_000,
      scopes: PERMISSIONS,
    },
    membership: {
      principalId: `user-${tenantId}`,
      tenantId,
      workspaceId,
      permissions: PERMISSIONS,
    },
    expectedAudience: "https://mcp.example/mcp",
    requestId: `req-${tenantId}-${workspaceId}`,
    deadlineAt: Date.now() + 30_000,
    signal: new AbortController().signal,
  });
}

describe("#189 privacy deletion paths, full doc IDs, secure_delete, and retention", () => {
  beforeEach(() => {
    vi.stubEnv("CACHE_DB_PATH", ":memory:");
    vi.stubEnv("NODE_ENV", "test");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("enables PRAGMA secure_delete=ON on shared SQLite handles", () => {
    const db = openSharedSqlite(":memory:");
    try {
      expect(db.pragma("secure_delete", { simple: true })).toBe(1);
    } finally {
      db.close();
    }
  });

  it("advertises forget_document and clear_cache as destructive idempotent tools with outputSchema", () => {
    const byName = new Map(TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));
    for (const name of ["forget_document", "clear_cache"]) {
      const tool = byName.get(name);
      expect(tool, name).toBeDefined();
      expect(tool?.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      });
      expect(tool?.outputSchema).toBeDefined();
    }
  });

  it("exposes full document IDs in ingest_document/list_index and deletes docs + graph via forget_document", async () => {
    const server = new WebSearchServer();
    const ctx = () => createLocalRequestContext();

    const ingested = await server.callTool(
      "ingest_document",
      {
        content: "Kubernetes and PgBouncer work together for PostgreSQL connection pooling.",
        title: "Pooling Architecture",
        source: "https://example.com/pooling",
      },
      ctx(),
    );
    const fullId = String(ingested.structuredContent?.id);
    expect(fullId.length).toBeGreaterThan(20);
    // Full doc ID must appear verbatim in text output (not truncated to 12 chars).
    expect(ingested.content[0].text).toContain(fullId);

    const listed = await server.callTool("list_index", {}, ctx());
    expect(listed.content[0].text).toContain(fullId);

    const forgotten = await server.callTool("forget_document", { id: fullId }, ctx());
    expect(forgotten.isError).toBeUndefined();
    expect(forgotten.structuredContent).toMatchObject({ id: fullId, deleted: true });

    const listedAfter = await server.callTool("list_index", {}, ctx());
    expect(listedAfter.structuredContent).toMatchObject({ docCount: 0, documents: [] });

    const relatedAfter = await server.callTool("find_related", { entity: "Kubernetes" }, ctx());
    expect(relatedAfter.structuredContent).toMatchObject({ documents: [], relatedEntities: [] });

    // Deleting a non-existent document returns isError: true and deleted: false.
    const missing = await server.callTool("forget_document", { id: fullId }, ctx());
    expect(missing.isError).toBe(true);
    expect(missing.structuredContent).toMatchObject({ id: fullId, deleted: false });
  });

  it("clears cache and/or session memory via clear_cache", async () => {
    const server = new WebSearchServer();
    const ctx = () => createLocalRequestContext();

    await server.callTool("remember", { text: "Ephemeral secret note", session: "s1" }, ctx());
    const clearedCacheOnly = await server.callTool("clear_cache", { target: "cache" }, ctx());
    expect(clearedCacheOnly.isError).toBeUndefined();
    expect(clearedCacheOnly.structuredContent).toMatchObject({
      target: "cache",
      clearedCache: true,
      clearedMemoryNotes: 0,
    });
    const stillThere = await server.callTool("recall", { session: "s1" }, ctx());
    expect(stillThere.structuredContent).toMatchObject({ totalCount: 1 });

    const clearedAll = await server.callTool("clear_cache", { target: "all" }, ctx());
    expect(clearedAll.isError).toBeUndefined();
    expect(clearedAll.structuredContent).toMatchObject({
      target: "all",
      clearedCache: true,
      clearedMemoryNotes: 1,
    });
    const gone = await server.callTool("recall", { session: "s1" }, ctx());
    expect(gone.structuredContent).toMatchObject({ totalCount: 0 });
  });

  it("purges all hosted data for a target tenant/workspace without touching other tenants", async () => {
    const db = openSharedSqlite(":memory:");
    try {
      const ctxA = hostedContext("tenant-a", "ws-1");
      const ctxB = hostedContext("tenant-b", "ws-1");

      const memA = new SessionMemory(":memory:", { context: ctxA, db });
      const memB = new SessionMemory(":memory:", { context: ctxB, db });
      memA.remember("Tenant A note");
      memB.remember("Tenant B note");

      const idxA = new KnowledgeIndex(":memory:", { context: ctxA, db, enableEmbeddings: false });
      const idxB = new KnowledgeIndex(":memory:", { context: ctxB, db, enableEmbeddings: false });
      const docA = idxA.ingest({ content: "Kubernetes pooling doc for Tenant A", source: "https://a.example" });
      const docB = idxB.ingest({ content: "Kubernetes pooling doc for Tenant B", source: "https://b.example" });

      const graphA = new EntityGraph(":memory:", { context: ctxA, db });
      const graphB = new EntityGraph(":memory:", { context: ctxB, db });
      graphA.indexDocument({ docId: docA.id, source: docA.source, title: docA.title, content: docA.content });
      graphB.indexDocument({ docId: docB.id, source: docB.source, title: docB.title, content: docB.content });

      const vecA = new SQLiteVectorStore(":memory:", { context: ctxA, db, useNativeVectors: false });
      const vecB = new SQLiteVectorStore(":memory:", { context: ctxB, db, useNativeVectors: false });
      await vecA.setContent("https://a.example", "body a", "general");
      await vecB.setContent("https://b.example", "body b", "general");
      await vecA.add("q-a", [1, 0, 0], { query: "qa", results: [], timestamp: Date.now(), namespace: "fallback" });
      await vecB.add("q-b", [1, 0, 0], { query: "qb", results: [], timestamp: Date.now(), namespace: "fallback" });

      const purged = purgeTenantWorkspaceData(db, { tenantId: "tenant-a", workspaceId: "ws-1" });
      expect(purged.sessionNotes).toBe(1);
      expect(purged.knowledgeDocs).toBe(1);
      expect(purged.graphDocs).toBe(1);
      expect(purged.contentCache).toBe(1);
      expect(purged.semanticCache).toBe(1);

      // Tenant A is completely gone; Tenant B is completely untouched!
      expect(memA.list()).toHaveLength(0);
      expect(idxA.listDocs()).toHaveLength(0);
      expect(graphA.docsForEntity("Kubernetes")).toHaveLength(0);
      expect(await vecA.getContent("https://a.example")).toBeNull();

      expect(memB.list()).toHaveLength(1);
      expect(idxB.listDocs()).toHaveLength(1);
      expect(graphB.docsForEntity("Kubernetes")).toHaveLength(1);
      expect(await vecB.getContent("https://b.example")).not.toBeNull();
    } finally {
      db.close();
    }
  });

  it("documents per-store retention and deletion paths in README.md", () => {
    const readme = readFileSync("README.md", "utf8");
    expect(readme).toContain("forget_document");
    expect(readme).toContain("clear_cache");
    expect(readme).toContain("secure_delete");
  });
});
