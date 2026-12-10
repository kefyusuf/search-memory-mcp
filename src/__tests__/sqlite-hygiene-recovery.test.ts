import type Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { SQLiteVectorStore } from "../cache/sqlite-store.js";
import { cosineSimilarity } from "../cache/utils.js";
import { KnowledgeIndex } from "../knowledge/index-store.js";
import { SessionMemory } from "../memory/session-memory.js";
import {
  checkSqliteIntegrity,
  LOCAL_SCHEMA_VERSION,
  openSharedSqlite,
  rebuildDisposableCacheTables,
  runLocalSqliteMigrations,
} from "../storage/sqlite-handle.js";

describe("#187 local SQLite schema versioning, corruption recovery, and corrupt-row hygiene", () => {
  const openDbs: Database.Database[] = [];
  const track = (db: Database.Database) => {
    openDbs.push(db);
    return db;
  };

  afterEach(() => {
    for (const db of openDbs.splice(0)) {
      if (db.open) db.close();
    }
  });

  it("enforces PRAGMA foreign_keys=ON and journal_size_limit on shared SQLite handles", () => {
    const db = track(openSharedSqlite(":memory:"));
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(Number(db.pragma("journal_size_limit", { simple: true }))).toBeGreaterThan(0);

    // Verify ON DELETE CASCADE on knowledge_chunks works because foreign_keys=ON is active.
    const index = new KnowledgeIndex(":memory:", { db, enableEmbeddings: false });
    const doc = index.ingest({ content: "Foreign key cascade verification content." });
    const chunksBefore = (
      db.prepare("SELECT COUNT(*) AS n FROM knowledge_chunks WHERE doc_id = ?").get(doc.id) as { n: number }
    ).n;
    expect(chunksBefore).toBeGreaterThan(0);

    db.prepare("DELETE FROM knowledge_docs WHERE id = ?").run(doc.id);
    const chunksAfter = (
      db.prepare("SELECT COUNT(*) AS n FROM knowledge_chunks WHERE doc_id = ?").get(doc.id) as { n: number }
    ).n;
    expect(chunksAfter).toBe(0);
  });

  it("upgrades stale user_version schemas via ordered migrations and updates PRAGMA user_version", () => {
    const db = track(openSharedSqlite(":memory:"));
    // Simulate a legacy v0 database with semantic_cache_metadata lacking the namespace column.
    db.exec(`
      CREATE TABLE semantic_cache_metadata (
        id TEXT PRIMARY KEY,
        metadata TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        execution_mode TEXT NOT NULL DEFAULT 'local',
        tenant_id TEXT NOT NULL DEFAULT 'local',
        workspace_id TEXT NOT NULL DEFAULT 'local',
        entry_id TEXT
      );
      INSERT INTO semantic_cache_metadata (id, metadata, timestamp, entry_id)
      VALUES ('row-1', '{"query":"hi","namespace":"auto:v3:news","results":[],"timestamp":1}', 1, 'row-1');
    `);
    expect(db.pragma("user_version", { simple: true })).toBe(0);

    const migration = runLocalSqliteMigrations(db);
    expect(migration.fromVersion).toBe(0);
    expect(migration.toVersion).toBe(LOCAL_SCHEMA_VERSION);
    expect(db.pragma("user_version", { simple: true })).toBe(LOCAL_SCHEMA_VERSION);

    const row = db.prepare("SELECT namespace FROM semantic_cache_metadata WHERE id = 'row-1'").get() as {
      namespace: string;
    };
    expect(row.namespace).toBe("auto:v3:news");

    // Re-running is idempotent.
    const second = runLocalSqliteMigrations(db);
    expect(second.fromVersion).toBe(LOCAL_SCHEMA_VERSION);
    expect(second.toVersion).toBe(LOCAL_SCHEMA_VERSION);
  });

  it("runs integrity_check and rebuilds only disposable cache tables while preserving user notes", () => {
    const db = track(openSharedSqlite(":memory:"));
    const mem = new SessionMemory(":memory:", { db });
    mem.remember("Important user note that must never be deleted");
    const store = new SQLiteVectorStore(":memory:", { db, useNativeVectors: false });
    void store;

    expect(checkSqliteIntegrity(db)).toEqual({ ok: true, messages: ["ok"] });

    rebuildDisposableCacheTables(db);

    // Disposable cache tables are dropped; user session_notes remain completely intact!
    const cacheTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'content_cache'")
      .get();
    expect(cacheTable).toBeUndefined();

    const notes = mem.list();
    expect(notes).toHaveLength(1);
    expect(notes[0].text).toBe("Important user note that must never be deleted");
  });

  it("isolates and deletes corrupt semantic-cache rows without breaking healthy lookups, and guards cosineSimilarity", async () => {
    expect(cosineSimilarity([1, 0, 0], [1, 0])).toBe(0);
    expect(cosineSimilarity([], [])).toBe(0);

    const db = track(openSharedSqlite(":memory:"));
    const store = new SQLiteVectorStore(":memory:", { db, useNativeVectors: false });

    await store.add("good-row", [1, 0, 0], {
      query: "healthy query",
      results: [{ title: "Good", url: "https://example.com/good", snippet: "OK", source: "ddg" }],
      timestamp: Date.now(),
      namespace: "fallback",
    });

    // Inject a corrupt JSON row AND a wrong-dimension vector row directly into SQLite.
    db.prepare(
      `INSERT INTO vector_cache_fallback (id, vector, metadata, timestamp, execution_mode, tenant_id, workspace_id, entry_id, namespace)
       VALUES (?, ?, ?, ?, 'local', 'local', 'local', ?, 'fallback')`,
    ).run("corrupt-json", "[1,0,0]", "{not valid json", Date.now(), "corrupt-json");
    db.prepare(
      `INSERT INTO vector_cache_fallback (id, vector, metadata, timestamp, execution_mode, tenant_id, workspace_id, entry_id, namespace)
       VALUES (?, ?, ?, ?, 'local', 'local', 'local', ?, 'fallback')`,
    ).run(
      "wrong-dim",
      "[1,0]",
      JSON.stringify({ query: "bad dim", results: [], timestamp: Date.now(), namespace: "fallback" }),
      Date.now(),
      "wrong-dim",
    );

    const hits = await store.search([1, 0, 0], 5, "fallback");
    expect(hits).toHaveLength(1);
    expect(hits[0].id).toBe("good-row");

    // Malformed JSON row was pruned so it does not cause repeated parse errors.
    const corruptStillThere = db.prepare("SELECT id FROM vector_cache_fallback WHERE id = 'corrupt-json'").get();
    expect(corruptStillThere).toBeUndefined();
  });
});
