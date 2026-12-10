import Database from "better-sqlite3";
import * as sqlite_vec from "sqlite-vec";

export const DEFAULT_BUSY_TIMEOUT_MS = 5_000;
export const DEFAULT_JOURNAL_SIZE_LIMIT_BYTES = 64 * 1024 * 1024; // 64 MiB
export const LOCAL_SCHEMA_VERSION = 2;

const vecLoadedHandles = new WeakSet<Database.Database>();
const vecFailedHandles = new WeakSet<Database.Database>();

/**
 * Runs ordered, idempotent local SQLite schema migrations tracked via PRAGMA user_version.
 * Safe to invoke on brand-new or legacy unversioned (user_version = 0) databases.
 */
export function runLocalSqliteMigrations(db: Database.Database): { fromVersion: number; toVersion: number } {
  const fromVersion = Number(db.pragma("user_version", { simple: true }) ?? 0);
  if (fromVersion >= LOCAL_SCHEMA_VERSION) {
    return { fromVersion, toVersion: fromVersion };
  }

  db.transaction(() => {
    if (fromVersion < 1) {
      for (const table of ["semantic_cache_metadata", "vector_cache_fallback"]) {
        if (!tableExists(db, table)) continue;
        const cols = new Set(
          (db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((column) => column.name),
        );
        for (const name of ["execution_mode", "tenant_id", "workspace_id"]) {
          if (!cols.has(name)) {
            db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} TEXT NOT NULL DEFAULT 'local'`);
          }
        }
        if (!cols.has("entry_id")) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN entry_id TEXT`);
        }
        db.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_scope ON ${table}(execution_mode, tenant_id, workspace_id)`);
      }
      db.pragma("user_version = 1");
    }

    if (fromVersion < 2) {
      for (const table of ["semantic_cache_metadata", "vector_cache_fallback"]) {
        if (!tableExists(db, table)) continue;
        const cols = new Set(
          (db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((column) => column.name),
        );
        if (!cols.has("namespace")) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN namespace TEXT NOT NULL DEFAULT 'fallback'`);
          db.exec(`UPDATE ${table} SET namespace = COALESCE(json_extract(metadata, '$.namespace'), 'fallback')`);
        }
        db.exec(
          `CREATE INDEX IF NOT EXISTS idx_${table}_scope_namespace ON ${table}(execution_mode, tenant_id, workspace_id, namespace)`,
        );
      }
      db.pragma(`user_version = ${LOCAL_SCHEMA_VERSION}`);
    }
  })();

  return { fromVersion, toVersion: LOCAL_SCHEMA_VERSION };
}

/** Runs bounded PRAGMA integrity_check(10) against a SQLite database handle. */
export function checkSqliteIntegrity(db: Database.Database): { ok: boolean; messages: string[] } {
  try {
    const rows = db.pragma("integrity_check(10)") as Array<{ integrity_check?: string }>;
    const messages = rows.map((row) => String(row.integrity_check ?? "")).filter(Boolean);
    const ok = messages.length === 1 && messages[0].toLowerCase() === "ok";
    return { ok, messages };
  } catch (error) {
    return { ok: false, messages: [error instanceof Error ? error.message : String(error)] };
  }
}

/**
 * Drops only disposable web/search cache tables so cache corruption can be
 * recovered automatically without ever touching user memory notes or indexed docs.
 */
export function rebuildDisposableCacheTables(db: Database.Database): void {
  db.exec(`
    DROP TABLE IF EXISTS content_cache;
    DROP TABLE IF EXISTS semantic_cache_metadata;
    DROP TABLE IF EXISTS semantic_cache_vec;
    DROP TABLE IF EXISTS vector_cache_fallback;
  `);
}

/**
 * Open a SQLite database handle with durable WAL settings, busy timeout,
 * foreign key enforcement, and bounded WAL size. Closes the handle on any
 * pragma failure so callers never leak file descriptors.
 */
export function openSharedSqlite(dbPath: string): Database.Database {
  const db = new Database(dbPath);
  try {
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = FULL");
    db.pragma("temp_store = MEMORY");
    db.pragma(`busy_timeout = ${DEFAULT_BUSY_TIMEOUT_MS}`);
    db.pragma("foreign_keys = ON");
    db.pragma("secure_delete = ON");
    db.pragma(`journal_size_limit = ${DEFAULT_JOURNAL_SIZE_LIMIT_BYTES}`);
    return db;
  } catch (error) {
    try {
      db.close();
    } catch {
      /* already closed */
    }
    throw error;
  }
}

/**
 * Truncate the WAL file on clean shutdown before closing the handle.
 * Safe to call multiple times or on in-memory databases.
 */
export function closeSharedSqlite(db: Database.Database | undefined): void {
  if (!db?.open) return;
  try {
    db.pragma("wal_checkpoint(TRUNCATE)");
  } catch {
    /* ignore on in-memory or read-only databases */
  } finally {
    if (db.open) db.close();
  }
}

/** Load sqlite-vec at most once per handle; returns true when available. */
export function ensureSqliteVecLoaded(db: Database.Database): boolean {
  if (vecLoadedHandles.has(db)) return true;
  if (vecFailedHandles.has(db)) return false;
  try {
    sqlite_vec.load(db);
    vecLoadedHandles.add(db);
    return true;
  } catch (error) {
    vecFailedHandles.add(db);
    console.error(
      "sqlite-vec unavailable for this database handle, skipping vector operations:",
      error instanceof Error ? error.message : String(error),
    );
    return false;
  }
}

/** Mark a handle as having sqlite-vec loaded (for callers that loaded it directly). */
export function markSqliteVecLoaded(db: Database.Database): void {
  vecLoadedHandles.add(db);
}

/** Unambiguous delimiter-safe scope key serialization (matching invocation-admission). */
export function serializeScopeKey(...parts: readonly string[]): string {
  return JSON.stringify(parts);
}

function tableExists(db: Database.Database, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

/**
 * Purge expired rows from content_cache, semantic_cache_metadata (+ semantic_cache_vec),
 * and vector_cache_fallback. When `scope` is omitted, cleans across all scopes (for
 * server-wide hosted maintenance); when `scope` is provided, restricts to that scope.
 */
export function purgeExpiredCacheRows(
  db: Database.Database,
  options: {
    contentMaxAgeMs?: number;
    defaultSearchTtlMs?: number;
    scope?: readonly [string, string, string];
    now?: number;
  },
): { content: number; semantic: number } {
  const now = options.now ?? Date.now();
  const scopeClause = options.scope ? "execution_mode = ? AND tenant_id = ? AND workspace_id = ?" : "1 = 1";
  const scopeParams = options.scope ? [...options.scope] : [];

  return db.transaction(() => {
    let content = 0;
    let semantic = 0;

    if (options.contentMaxAgeMs !== undefined && tableExists(db, "content_cache")) {
      content = db
        .prepare(`DELETE FROM content_cache WHERE ${scopeClause} AND timestamp < ?`)
        .run(...scopeParams, now - options.contentMaxAgeMs).changes;
    }

    if (options.defaultSearchTtlMs !== undefined) {
      const ttl = options.defaultSearchTtlMs;
      const expiredCondition = `${scopeClause} AND (timestamp + COALESCE(CAST(json_extract(metadata, '$.ttlMs') AS INTEGER), ?)) < ?`;

      if (tableExists(db, "semantic_cache_metadata")) {
        const expiredIds = (
          db
            .prepare(`SELECT id FROM semantic_cache_metadata WHERE ${expiredCondition}`)
            .all(...scopeParams, ttl, now) as Array<{ id: string }>
        ).map((row) => row.id);

        if (expiredIds.length > 0) {
          if (tableExists(db, "semantic_cache_vec") && ensureSqliteVecLoaded(db)) {
            const deleteVec = db.prepare("DELETE FROM semantic_cache_vec WHERE id = ?");
            for (const id of expiredIds) deleteVec.run(id);
          }
          const deleteMeta = db.prepare("DELETE FROM semantic_cache_metadata WHERE id = ?");
          for (const id of expiredIds) {
            semantic += deleteMeta.run(id).changes;
          }
        }
      }

      if (tableExists(db, "vector_cache_fallback")) {
        semantic += db
          .prepare(`DELETE FROM vector_cache_fallback WHERE ${expiredCondition}`)
          .run(...scopeParams, ttl, now).changes;
      }
    }

    return { content, semantic };
  })();
}

export type TenantPurgeCounts = {
  sessionNotes: number;
  knowledgeDocs: number;
  graphDocs: number;
  contentCache: number;
  semanticCache: number;
};

/**
 * Atomically purges all persisted hosted data for a tenant (or a single
 * workspace within that tenant) across session memory, knowledge index,
 * entity graph, and content/semantic caches. Never touches local-mode rows.
 */
export function purgeTenantWorkspaceData(
  db: Database.Database,
  target: { tenantId: string; workspaceId?: string },
): TenantPurgeCounts {
  const scopeClause = target.workspaceId
    ? "execution_mode = 'hosted' AND tenant_id = ? AND workspace_id = ?"
    : "execution_mode = 'hosted' AND tenant_id = ?";
  const params = target.workspaceId ? [target.tenantId, target.workspaceId] : [target.tenantId];

  return db.transaction(() => {
    let sessionNotes = 0;
    let knowledgeDocs = 0;
    let graphDocs = 0;
    let contentCache = 0;
    let semanticCache = 0;

    if (tableExists(db, "session_notes")) {
      sessionNotes = db.prepare(`DELETE FROM session_notes WHERE ${scopeClause}`).run(...params).changes;
    }

    if (tableExists(db, "knowledge_docs")) {
      const docIds = (
        db.prepare(`SELECT id FROM knowledge_docs WHERE ${scopeClause}`).all(...params) as Array<{ id: string }>
      ).map((row) => row.id);
      if (docIds.length > 0) {
        if (
          tableExists(db, "knowledge_chunks_vec") &&
          ensureSqliteVecLoaded(db) &&
          tableExists(db, "knowledge_chunks")
        ) {
          const delVec = db.prepare(
            "DELETE FROM knowledge_chunks_vec WHERE id IN (SELECT id FROM knowledge_chunks WHERE doc_id = ?)",
          );
          for (const docId of docIds) delVec.run(docId);
        }
        if (tableExists(db, "knowledge_chunks_fts")) {
          const delFts = db.prepare("DELETE FROM knowledge_chunks_fts WHERE doc_id = ?");
          for (const docId of docIds) delFts.run(docId);
        }
        if (tableExists(db, "knowledge_chunks")) {
          const delChunks = db.prepare("DELETE FROM knowledge_chunks WHERE doc_id = ?");
          for (const docId of docIds) delChunks.run(docId);
        }
      }
      knowledgeDocs = db.prepare(`DELETE FROM knowledge_docs WHERE ${scopeClause}`).run(...params).changes;
    }

    if (tableExists(db, "graph_doc_entities")) {
      db.prepare(`DELETE FROM graph_doc_entities WHERE ${scopeClause}`).run(...params);
    }
    if (tableExists(db, "graph_entities")) {
      db.prepare(`DELETE FROM graph_entities WHERE ${scopeClause}`).run(...params);
    }
    if (tableExists(db, "graph_docs")) {
      graphDocs = db.prepare(`DELETE FROM graph_docs WHERE ${scopeClause}`).run(...params).changes;
    }

    if (tableExists(db, "content_cache")) {
      contentCache = db.prepare(`DELETE FROM content_cache WHERE ${scopeClause}`).run(...params).changes;
    }

    if (tableExists(db, "semantic_cache_metadata")) {
      if (tableExists(db, "semantic_cache_vec") && ensureSqliteVecLoaded(db)) {
        db.prepare(
          `DELETE FROM semantic_cache_vec WHERE id IN (SELECT id FROM semantic_cache_metadata WHERE ${scopeClause})`,
        ).run(...params);
      }
      semanticCache += db.prepare(`DELETE FROM semantic_cache_metadata WHERE ${scopeClause}`).run(...params).changes;
    }
    if (tableExists(db, "vector_cache_fallback")) {
      semanticCache += db.prepare(`DELETE FROM vector_cache_fallback WHERE ${scopeClause}`).run(...params).changes;
    }

    return { sessionNotes, knowledgeDocs, graphDocs, contentCache, semanticCache };
  })();
}
