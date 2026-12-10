import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SQLiteVectorStore } from "../cache/sqlite-store.js";
import { EntityGraph } from "../graph/entity-graph.js";
import { TenantStoreCache } from "../hosted/tenant-stores.js";
import { UsageCounters } from "../hosted/usage.js";
import { PostgresMembershipResolver } from "../identity/postgres-membership.js";
import { KnowledgeIndex } from "../knowledge/index-store.js";
import { SessionMemory } from "../memory/session-memory.js";
import { createHostedRequestContext, type RequestContext } from "../runtime/request-context.js";
import { closeSharedSqlite, openSharedSqlite, purgeExpiredCacheRows } from "../storage/sqlite-handle.js";

function makeContext(overrides: {
  principalId?: string;
  tenantId?: string;
  workspaceId?: string;
  permissions?: string[];
  deadlineAt?: number;
  signal?: AbortSignal;
}): RequestContext {
  const permissions = overrides.permissions ?? [
    "memory:read",
    "memory:write",
    "search:read",
    "content:read",
    "knowledge:read",
    "knowledge:write",
    "status:read",
    "cache:manage",
  ];
  const principalId = overrides.principalId ?? "alice";
  const tenantId = overrides.tenantId ?? "tenant-a";
  const workspaceId = overrides.workspaceId ?? "workspace-a1";
  return createHostedRequestContext({
    authorization: {
      subject: principalId,
      audiences: ["mcp"],
      scopes: permissions,
      expiresAt: Date.now() + 60_000,
    },
    membership: { principalId, tenantId, workspaceId, permissions },
    expectedAudience: "mcp",
    requestId: `req-${principalId}-${Math.random().toString(36).slice(2)}`,
    deadlineAt: overrides.deadlineAt ?? Date.now() + 60_000,
    signal: overrides.signal ?? new AbortController().signal,
  });
}

describe("issue #169: hosted RequestContext decoupling, shared SQLite handle, and integrity", () => {
  const dirs: string[] = [];

  function tempDb(name = "app.db"): string {
    const dir = mkdtempSync(join(tmpdir(), "issue-169-"));
    dirs.push(dir);
    return join(dir, name);
  }

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of dirs.splice(0)) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* temp cleanup */
      }
    }
  });

  it("serves subsequent workspace requests after the first request's deadline expires or aborts", () => {
    const now = 1_800_000_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const dbPath = tempDb();
    const cache = new TenantStoreCache({ appDbPath: dbPath });
    try {
      const firstAbort = new AbortController();
      const firstCtx = makeContext({
        deadlineAt: now + 30_000,
        signal: firstAbort.signal,
      });
      cache.memoryFor(firstCtx).remember("first note");

      // First request disconnects and its deadline elapses past HOSTED_REQUEST_TIMEOUT_MS.
      firstAbort.abort();
      clock.mockReturnValue(now + 31_000);

      // Fresh request to the exact same workspace must succeed.
      const secondCtx = makeContext({ deadlineAt: now + 91_000 });
      const notes = cache.memoryFor(secondCtx).list();
      expect(notes.map((n) => n.text)).toEqual(["first note"]);
      cache.memoryFor(secondCtx).remember("second note");
      expect(cache.memoryFor(secondCtx).list()).toHaveLength(2);
    } finally {
      cache.close();
    }
  });

  it("enforces each principal's own permissions in the same workspace regardless of call order", () => {
    const dbPath = tempDb();
    const cache = new TenantStoreCache({ appDbPath: dbPath });
    try {
      // Order 1: full-grant Principal A first, then read-only Principal B.
      const adminA = makeContext({ principalId: "alice", permissions: ["memory:read", "memory:write"] });
      const readerB = makeContext({ principalId: "bob", permissions: ["memory:read"] });
      cache.memoryFor(adminA).remember("seeded by alice");
      expect(
        cache
          .memoryFor(readerB)
          .list()
          .map((n) => n.text),
      ).toEqual(["seeded by alice"]);
      expect(() => cache.memoryFor(readerB).remember("forbidden write by bob")).toThrow("forbidden");

      // Order 2: read-only Principal B first in a new workspace, then full-grant Principal A.
      const readerWs2 = makeContext({
        principalId: "bob",
        workspaceId: "workspace-a2",
        permissions: ["memory:read"],
      });
      const adminWs2 = makeContext({
        principalId: "alice",
        workspaceId: "workspace-a2",
        permissions: ["memory:read", "memory:write"],
      });
      expect(cache.memoryFor(readerWs2).list()).toEqual([]);
      expect(() => cache.memoryFor(readerWs2).remember("still forbidden")).toThrow("forbidden");
      const created = cache.memoryFor(adminWs2).remember("allowed write by alice");
      expect(created.text).toBe("allowed write by alice");
    } finally {
      cache.close();
    }
  });

  it("does not close the underlying SQLite handle under an active facade when scope cache evicts", () => {
    const dbPath = tempDb();
    const cache = new TenantStoreCache({ appDbPath: dbPath, maxStores: 1 });
    try {
      const ws1 = cache.memoryFor(makeContext({ workspaceId: "workspace-a1" }));
      ws1.remember("in-flight before eviction");

      // Touching another workspace evicts workspace-a1 from the bounded scope tracker.
      cache.memoryFor(makeContext({ workspaceId: "workspace-a2" })).remember("other ws");

      // The already-acquired facade for workspace-a1 must still complete its work on the shared handle.
      expect(ws1.list().map((n) => n.text)).toEqual(["in-flight before eviction"]);
      ws1.remember("in-flight after eviction");
      expect(ws1.list()).toHaveLength(2);
    } finally {
      cache.close();
    }
  });

  it("sets busy_timeout, foreign_keys, and journal_size_limit and checkpoints WAL on clean close", () => {
    const dbPath = tempDb();
    const mem = new SessionMemory(dbPath);
    try {
      const db = (mem as unknown as { db: Database.Database }).db;
      expect(db.pragma("busy_timeout", { simple: true })).toBe(5000);
      expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
      expect(Number(db.pragma("journal_size_limit", { simple: true }))).toBeGreaterThan(0);
      mem.remember("checkpoint test note");
    } finally {
      mem.close();
    }
    const walPath = `${dbPath}-wal`;
    if (existsSync(walPath)) {
      expect(statSync(walPath).size).toBe(0);
    }
  });

  it("prevents scope key delimiter collisions in UsageCounters and TenantStoreCache", () => {
    const usage = new UsageCounters();
    usage.record("a|b", "c", "remember", true);
    usage.record("a", "b|c", "remember", false);
    const snap = usage.snapshot();
    expect(snap.scopes).toHaveLength(2);
    expect(snap.scopes).toEqual([
      { tenantId: "a", workspaceId: "b|c", tool: "remember", calls: 1, errors: 1 },
      { tenantId: "a|b", workspaceId: "c", tool: "remember", calls: 1, errors: 0 },
    ]);

    const dbPath = tempDb();
    const cache = new TenantStoreCache({ appDbPath: dbPath });
    try {
      cache.memoryFor(makeContext({ tenantId: "a|b", workspaceId: "c" })).remember("first");
      cache.memoryFor(makeContext({ tenantId: "a", workspaceId: "b|c" })).remember("second");
      expect(cache.size).toBe(2);
    } finally {
      cache.close();
    }
  });

  it("enforces identifier character allowlist in PostgresMembershipResolver and migration SQL", async () => {
    const resolver = new PostgresMembershipResolver({
      connectionString: "postgresql://reader@127.0.0.1/test",
      issuer: "https://auth.example.com",
      maxConcurrentLookups: 2,
      lookupTimeoutMs: 500,
    });
    const baseInput = {
      issuer: "https://auth.example.com",
      requestId: "r1",
      deadlineAt: Date.now() + 60_000,
      signal: new AbortController().signal,
    };
    try {
      await expect(
        resolver.resolveMembership("alice|injected", "ws-1", { ...baseInput, workspaceId: "ws-1" }),
      ).resolves.toBeNull();
      await expect(
        resolver.resolveMembership("alice' OR TRUE --", "ws-1", { ...baseInput, workspaceId: "ws-1" }),
      ).resolves.toBeNull();
      await expect(resolver.resolveMembership("alice", "ws|1", { ...baseInput, workspaceId: "ws|1" })).rejects.toThrow(
        "invalid_context",
      );
      await expect(resolver.resolveMembership("alice", "ws 1", { ...baseInput, workspaceId: "ws 1" })).rejects.toThrow(
        "invalid_context",
      );
    } finally {
      await resolver.close();
    }

    const migrationSql = readFileSync(join(process.cwd(), "migrations/0001-hosted-membership.sql"), "utf8");
    expect(migrationSql).toMatch(/workspace_id.*~/);
    expect(migrationSql).toMatch(/tenant_id.*~/);
    expect(migrationSql).toMatch(/principal_id.*~/);
  });

  it.each([true, false])(
    "purges expired semantic cache entries (nativeVectors=%s) while retaining fresh ones",
    async (useNativeVectors) => {
      const dbPath = tempDb(`semantic-${useNativeVectors}.db`);
      const now = 1_800_000_000_000;
      const clock = vi.spyOn(Date, "now").mockReturnValue(now);
      const store = new SQLiteVectorStore(dbPath, { useNativeVectors });
      try {
        const vec = [1, ...Array(383).fill(0)];
        await store.add("expired-key", vec, {
          query: "old",
          results: [],
          timestamp: now,
          ttlMs: 1_000,
        });
        await store.add("fresh-key", vec, {
          query: "new",
          results: [],
          timestamp: now,
          ttlMs: 60_000,
        });
        clock.mockReturnValue(now + 5_000);
        const removed = store.deleteExpiredSemantic(60_000);
        expect(removed).toBe(1);
        expect(store.getStats().vectorCount).toBe(1);
        const remaining = await store.search(vec, 10);
        expect(remaining.map((m) => m.id)).toEqual(["fresh-key"]);
      } finally {
        store.close();
      }
      if (useNativeVectors) {
        const probe = new Database(dbPath);
        sqliteVec.load(probe);
        try {
          const vecCount = (probe.prepare("SELECT COUNT(*) AS n FROM semantic_cache_vec").get() as { n: number }).n;
          expect(vecCount).toBe(1);
        } finally {
          probe.close();
        }
      }
    },
  );

  it("keeps EntityGraph mention_count accurate on re-index and removes orphan graph rows on KnowledgeIndex.deleteDoc", () => {
    const dbPath = tempDb();
    const index = new KnowledgeIndex(dbPath, { enableEmbeddings: false });
    const graph = new EntityGraph(dbPath);
    try {
      const doc = index.ingest({
        source: "https://example.com/pg",
        title: "PostgreSQL",
        content: "PostgreSQL and Redis work together with PostgreSQL.",
      });
      graph.indexDocument({ docId: doc.id, source: doc.source, title: doc.title, content: doc.content });
      // Re-indexing the exact same docId must NOT inflate mention_count.
      graph.indexDocument({ docId: doc.id, source: doc.source, title: doc.title, content: doc.content });

      const probe = new Database(dbPath);
      try {
        const pgRow = probe
          .prepare("SELECT mention_count FROM graph_entities WHERE LOWER(name) = 'postgresql'")
          .get() as { mention_count: number };
        expect(pgRow.mention_count).toBe(2);
      } finally {
        probe.close();
      }

      // Deleting the document via KnowledgeIndex must also clean up orphan graph rows & counts.
      expect(index.deleteDoc(doc.id)).toBe(true);
      expect(graph.entitiesForDoc(doc.id)).toEqual([]);
      expect(graph.getStats()).toEqual({ entityCount: 0, docCount: 0, linkCount: 0 });
    } finally {
      graph.close();
      index.close();
    }
  });

  it("shares one SQLite handle across all four stores and purges expired rows across all hosted scopes", async () => {
    const dbPath = tempDb();
    const now = 1_800_000_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const sharedDb = openSharedSqlite(dbPath);
    try {
      const ctxA = makeContext({ tenantId: "tenant-a", workspaceId: "ws-a" });
      const ctxB = makeContext({ tenantId: "tenant-b", workspaceId: "ws-b" });

      const memA = new SessionMemory(dbPath, { context: ctxA, db: sharedDb });
      const vecA = new SQLiteVectorStore(dbPath, { context: ctxA, db: sharedDb });
      const vecB = new SQLiteVectorStore(dbPath, { context: ctxB, db: sharedDb });
      const idxA = new KnowledgeIndex(dbPath, { context: ctxA, db: sharedDb, enableEmbeddings: false });
      const graphA = new EntityGraph(dbPath, { context: ctxA, db: sharedDb });

      memA.remember("shared handle note");
      const doc = idxA.ingest({ source: "src:1", title: "Doc", content: "Kubernetes and PostgreSQL" });
      graphA.indexDocument({ docId: doc.id, source: doc.source, title: doc.title, content: doc.content });
      await vecA.setContent("https://a.example", "old A", "docs");
      await vecB.setContent("https://b.example", "old B", "docs");
      const vec = [1, ...Array(383).fill(0)];
      await vecA.add("k1", vec, { query: "q1", results: [], timestamp: now, ttlMs: 1_000 });
      await vecB.add("k2", vec, { query: "q2", results: [], timestamp: now, ttlMs: 60_000 });

      // Closing non-owning facades must NOT close the shared handle.
      memA.close();
      vecA.close();
      idxA.close();
      graphA.close();
      expect(sharedDb.open).toBe(true);

      clock.mockReturnValue(now + 5_000);
      const purged = purgeExpiredCacheRows(sharedDb, {
        contentMaxAgeMs: 1_000,
        defaultSearchTtlMs: 60_000,
      });
      expect(purged).toEqual({ content: 2, semantic: 1 });
      expect(vecB.getStats()).toEqual({ contentCount: 0, vectorCount: 1 });
    } finally {
      closeSharedSqlite(sharedDb);
    }
    expect(sharedDb.open).toBe(false);
  });

  it("decrements mention_count cleanly on EntityGraph.deleteDocument while retaining shared entities", () => {
    const dbPath = tempDb();
    const graph = new EntityGraph(dbPath);
    try {
      graph.indexDocument({ docId: "d1", source: "s1", title: "t1", content: "PostgreSQL and Redis" });
      graph.indexDocument({ docId: "d2", source: "s2", title: "t2", content: "PostgreSQL and Docker" });
      expect(graph.deleteDocument("d1")).toBe(true);
      expect(graph.entitiesForDoc("d1")).toEqual([]);
      expect(graph.docsForEntity("Redis")).toEqual([]);
      expect(graph.docsForEntity("PostgreSQL").map((d) => d.docId)).toEqual(["d2"]);
      expect(graph.getStats()).toEqual({ entityCount: 2, docCount: 1, linkCount: 2 });
    } finally {
      graph.close();
    }
  });
});
