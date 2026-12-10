import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { LEGACY_EMBEDDING_IDENTITY } from "./model-manifest.js";
import type { IVectorStore, VectorMatch, CacheMetadata, ContentEntry } from "./types.js";
import { cosineSimilarity } from "./utils.js";
import { logEvent } from "../observability/logger.js";
import {
  assertRequestContext,
  InvocationError,
  type Permission,
  type RequestContext,
} from "../runtime/request-context.js";
import {
  closeSharedSqlite,
  ensureSqliteVecLoaded,
  openSharedSqlite,
  purgeExpiredCacheRows,
} from "../storage/sqlite-handle.js";

const initializedVectorHandles = new WeakSet<Database.Database>();
const initializedNativeVecHandles = new WeakSet<Database.Database>();

export class SQLiteVectorStore implements IVectorStore {
  private db: Database.Database;
  private readonly ownsDb: boolean;
  private isVecEnabled = false;
  private readonly context: RequestContext | undefined;
  private readonly scope: readonly [string, string, string];
  private readonly scopeWhere = "execution_mode = ? AND tenant_id = ? AND workspace_id = ?";

  constructor(
    dbPath: string = "cache.db",
    options: { context?: RequestContext; useNativeVectors?: boolean; db?: Database.Database } = {},
  ) {
    if ("context" in options) assertRequestContext(options.context);
    this.context = options.context;
    this.scope = this.context
      ? [this.context.mode, this.context.tenantId, this.context.workspaceId]
      : ["local", "local", "local"];
    this.ownsDb = !options.db;
    this.db = options.db ?? openSharedSqlite(dbPath);
    if (options.useNativeVectors !== false) this.tryEnableVec();
    const needsBaseInit = !initializedVectorHandles.has(this.db);
    const needsVecInit = this.isVecEnabled && !initializedNativeVecHandles.has(this.db);
    if (needsBaseInit || needsVecInit) {
      try {
        this.db.transaction(() => this.init(needsBaseInit, needsVecInit))();
        if (needsBaseInit) initializedVectorHandles.add(this.db);
        if (this.isVecEnabled) initializedNativeVecHandles.add(this.db);
      } catch (error) {
        if (this.ownsDb) closeSharedSqlite(this.db);
        throw error;
      }
    }
  }

  private tryEnableVec() {
    if (ensureSqliteVecLoaded(this.db)) {
      this.isVecEnabled = true;
    } else {
      console.error("Failed to load sqlite-vec, falling back to JS-based search");
    }
  }

  private init(initBase: boolean, initVec: boolean) {
    if (initBase) {
      const columns = this.db.pragma("table_info(content_cache)") as Array<{ name: string }>;
      const legacy = columns.length > 0 && !columns.some((column) => column.name === "execution_mode");
      if (legacy) this.db.exec("ALTER TABLE content_cache RENAME TO content_cache_legacy");
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS content_cache (
          execution_mode TEXT NOT NULL, tenant_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
          url TEXT NOT NULL, content TEXT NOT NULL, category TEXT NOT NULL, timestamp INTEGER NOT NULL,
          published_at TEXT,
          PRIMARY KEY (execution_mode, tenant_id, workspace_id, url)
        );
        CREATE TABLE IF NOT EXISTS semantic_cache_metadata (id TEXT PRIMARY KEY, metadata TEXT NOT NULL, timestamp INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS vector_cache_fallback (id TEXT PRIMARY KEY, vector TEXT NOT NULL, metadata TEXT NOT NULL, timestamp INTEGER NOT NULL);
      `);
      if (legacy) {
        this.db.exec(`INSERT INTO content_cache (execution_mode, tenant_id, workspace_id, url, content, category, timestamp)
          SELECT 'local', 'local', 'local', url, content, category, timestamp FROM content_cache_legacy;
          DROP TABLE content_cache_legacy;`);
      }
      // Additive: caches created before publication dates were stored keep their rows.
      const contentColumns = new Set(
        (this.db.pragma("table_info(content_cache)") as Array<{ name: string }>).map((column) => column.name),
      );
      if (!contentColumns.has("published_at")) this.db.exec("ALTER TABLE content_cache ADD COLUMN published_at TEXT");
      for (const table of ["semantic_cache_metadata", "vector_cache_fallback"]) {
        const names = new Set(
          (this.db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((column) => column.name),
        );
        for (const name of ["execution_mode", "tenant_id", "workspace_id"]) {
          if (!names.has(name)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} TEXT NOT NULL DEFAULT 'local'`);
        }
        if (!names.has("entry_id")) this.db.exec(`ALTER TABLE ${table} ADD COLUMN entry_id TEXT`);
        if (!names.has("namespace")) {
          this.db.exec(`ALTER TABLE ${table} ADD COLUMN namespace TEXT NOT NULL DEFAULT 'fallback'`);
          this.db.exec(`UPDATE ${table} SET namespace = COALESCE(json_extract(metadata, '$.namespace'), 'fallback')`);
        }
        if (!names.has("embedding_identity")) {
          this.db.exec(
            `ALTER TABLE ${table} ADD COLUMN embedding_identity TEXT NOT NULL DEFAULT '${LEGACY_EMBEDDING_IDENTITY}'`,
          );
          this.db.exec(
            `UPDATE ${table} SET embedding_identity = COALESCE(json_extract(metadata, '$.embeddingIdentity'), '${LEGACY_EMBEDDING_IDENTITY}')`,
          );
        }
        this.db.exec(
          `CREATE INDEX IF NOT EXISTS idx_${table}_scope ON ${table}(execution_mode, tenant_id, workspace_id)`,
        );
        this.db.exec(
          `CREATE INDEX IF NOT EXISTS idx_${table}_scope_namespace ON ${table}(execution_mode, tenant_id, workspace_id, namespace)`,
        );
      }
    }
    if (initVec && this.isVecEnabled) {
      try {
        this.db.exec(
          "CREATE VIRTUAL TABLE IF NOT EXISTS semantic_cache_vec USING vec0(id TEXT PRIMARY KEY, embedding float[384])",
        );
      } catch (error) {
        this.isVecEnabled = false;
        console.error("Failed to initialize sqlite-vec tables, falling back to JS-based search:", error);
      }
    }
  }

  /** Cache fills are internal effects of read tools; maintenance requires an explicit grant. */
  assertAccess(permission: Permission): void {
    if (!this.context) return; // Legacy local adapter only.
    assertRequestContext(this.context);
    if (!this.context.permissions.includes(permission)) throw new InvocationError("forbidden");
  }

  private physicalId(id: string): string {
    return this.scope[0] === "local"
      ? id
      : createHash("sha256")
          .update(JSON.stringify([...this.scope, id]))
          .digest("hex");
  }

  private hasNativeTable(): boolean {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'semantic_cache_vec'").get())
      return false;
    return ensureSqliteVecLoaded(this.db);
  }

  async add(id: string, vector: number[], metadata: CacheMetadata): Promise<void> {
    this.assertAccess("search:read");
    const physicalId = this.physicalId(id);
    this.db.transaction(() => {
      const table = this.isVecEnabled ? "semantic_cache_metadata" : "vector_cache_fallback";
      const existing = this.db
        .prepare(`SELECT execution_mode, tenant_id, workspace_id FROM ${table} WHERE id = ?`)
        .get(physicalId) as { execution_mode: string; tenant_id: string; workspace_id: string } | undefined;
      if (
        existing &&
        [existing.execution_mode, existing.tenant_id, existing.workspace_id].some(
          (value, index) => value !== this.scope[index],
        )
      ) {
        throw new InvocationError("cache_key_conflict");
      }
      const ns = metadata.namespace ?? "fallback";
      const embeddingIdentity = metadata.embeddingIdentity ?? LEGACY_EMBEDDING_IDENTITY;
      if (this.isVecEnabled) {
        // vec0 does not support replacement; keep refresh and metadata changes atomic.
        this.db.prepare("DELETE FROM semantic_cache_vec WHERE id = ?").run(physicalId);
        this.db
          .prepare("INSERT INTO semantic_cache_vec(id, embedding) VALUES (?, ?)")
          .run(physicalId, new Float32Array(vector));
        this.db
          .prepare(
            "INSERT OR REPLACE INTO semantic_cache_metadata(id, metadata, timestamp, execution_mode, tenant_id, workspace_id, entry_id, namespace, embedding_identity) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(physicalId, JSON.stringify(metadata), Date.now(), ...this.scope, id, ns, embeddingIdentity);
      } else {
        this.db
          .prepare(
            "INSERT OR REPLACE INTO vector_cache_fallback(id, vector, metadata, timestamp, execution_mode, tenant_id, workspace_id, entry_id, namespace, embedding_identity) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            physicalId,
            JSON.stringify(vector),
            JSON.stringify(metadata),
            Date.now(),
            ...this.scope,
            id,
            ns,
            embeddingIdentity,
          );
      }
    })();
  }

  private parseMetadataRow(raw: string): CacheMetadata | null {
    try {
      const parsed = JSON.parse(raw) as Partial<CacheMetadata> | null;
      if (!parsed || typeof parsed !== "object" || typeof parsed.query !== "string" || !Array.isArray(parsed.results)) {
        return null;
      }
      return parsed as CacheMetadata;
    } catch {
      return null;
    }
  }

  private pruneCorruptRow(table: "semantic_cache_metadata" | "vector_cache_fallback", physicalId: string): void {
    try {
      this.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(physicalId);
      if (table === "semantic_cache_metadata" && this.hasNativeTable()) {
        this.db.prepare("DELETE FROM semantic_cache_vec WHERE id = ?").run(physicalId);
      }
    } catch {
      /* best-effort cleanup */
    }
  }

  async search(
    vector: number[],
    limit: number,
    namespace?: string,
    embeddingIdentity?: string,
  ): Promise<VectorMatch[]> {
    this.assertAccess("search:read");
    if (this.isVecEnabled) {
      const rows = this.db
        .prepare(`
        SELECT v.id AS physicalId, COALESCE(m.entry_id, m.id) AS id, vec_distance_cosine(v.embedding, ?) AS distance, m.metadata
        FROM semantic_cache_vec v JOIN semantic_cache_metadata m ON v.id = m.id
        WHERE m.execution_mode = ? AND m.tenant_id = ? AND m.workspace_id = ?
          AND (? IS NULL OR m.namespace = ?)
          AND (? IS NULL OR m.embedding_identity = ?)
        ORDER BY distance ASC LIMIT ?
      `)
        .all(
          new Float32Array(vector),
          ...this.scope,
          namespace ?? null,
          namespace ?? null,
          embeddingIdentity ?? null,
          embeddingIdentity ?? null,
          limit,
        ) as Array<{
        physicalId: string;
        id: string;
        distance: number;
        metadata: string;
      }>;
      const matches: VectorMatch[] = [];
      for (const row of rows) {
        const metadata = this.parseMetadataRow(row.metadata);
        if (!metadata) {
          logEvent("warn", "semantic_cache_corrupt_row_skipped", { table: "semantic_cache_metadata" });
          this.pruneCorruptRow("semantic_cache_metadata", row.physicalId);
          continue;
        }
        matches.push({ id: row.id, score: 1 - row.distance, metadata });
      }
      return matches;
    }
    const rows = this.db
      .prepare(`
      SELECT id AS physicalId, COALESCE(entry_id, id) AS id, vector, metadata FROM vector_cache_fallback WHERE ${this.scopeWhere}
        AND (? IS NULL OR namespace = ?)
        AND (? IS NULL OR embedding_identity = ?)
    `)
      .all(
        ...this.scope,
        namespace ?? null,
        namespace ?? null,
        embeddingIdentity ?? null,
        embeddingIdentity ?? null,
      ) as Array<{
      physicalId: string;
      id: string;
      vector: string;
      metadata: string;
    }>;
    const matches: VectorMatch[] = [];
    for (const row of rows) {
      const metadata = this.parseMetadataRow(row.metadata);
      let parsedVec: unknown;
      try {
        parsedVec = JSON.parse(row.vector);
      } catch {
        parsedVec = null;
      }
      if (
        !metadata ||
        !Array.isArray(parsedVec) ||
        parsedVec.length !== vector.length ||
        !parsedVec.every((n) => typeof n === "number" && Number.isFinite(n))
      ) {
        logEvent("warn", "semantic_cache_corrupt_row_skipped", { table: "vector_cache_fallback" });
        this.pruneCorruptRow("vector_cache_fallback", row.physicalId);
        continue;
      }
      matches.push({
        id: row.id,
        score: cosineSimilarity(vector, parsedVec as number[]),
        metadata,
      });
    }
    return matches.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  async clear(): Promise<void> {
    this.assertAccess("cache:manage");
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM content_cache WHERE ${this.scopeWhere}`).run(...this.scope);
      if (this.hasNativeTable()) {
        this.db
          .prepare(
            `DELETE FROM semantic_cache_vec WHERE id IN (SELECT id FROM semantic_cache_metadata WHERE ${this.scopeWhere})`,
          )
          .run(...this.scope);
      }
      for (const table of ["semantic_cache_metadata", "vector_cache_fallback"])
        this.db.prepare(`DELETE FROM ${table} WHERE ${this.scopeWhere}`).run(...this.scope);
    })();
  }

  getStats(): { contentCount: number; vectorCount: number } {
    this.assertAccess("status:read");
    const count = (table: string) =>
      (
        this.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${this.scopeWhere}`).get(...this.scope) as {
          n: number;
        }
      ).n;
    return {
      contentCount: count("content_cache"),
      vectorCount: count("semantic_cache_metadata") + count("vector_cache_fallback"),
    };
  }

  async getContent(url: string): Promise<ContentEntry | null> {
    this.assertAccess("content:read");
    return (
      (this.db
        .prepare(
          `SELECT url, content, category, timestamp, published_at AS publishedAt FROM content_cache WHERE ${this.scopeWhere} AND url = ?`,
        )
        .get(...this.scope, url) as ContentEntry | undefined) ?? null
    );
  }

  async setContent(url: string, content: string, category: string, publishedAt?: string): Promise<void> {
    this.assertAccess("content:read");
    this.db
      .prepare(
        "INSERT OR REPLACE INTO content_cache(execution_mode, tenant_id, workspace_id, url, content, category, timestamp, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(...this.scope, url, content, category, Date.now(), publishedAt ?? null);
  }

  deleteExpiredContent(maxAgeMs: number): number {
    this.assertAccess("cache:manage");
    return purgeExpiredCacheRows(this.db, { contentMaxAgeMs: maxAgeMs, scope: this.scope }).content;
  }

  deleteExpiredSemantic(defaultTtlMs: number): number {
    this.assertAccess("cache:manage");
    return purgeExpiredCacheRows(this.db, { defaultSearchTtlMs: defaultTtlMs, scope: this.scope }).semantic;
  }

  close(): void {
    if (this.ownsDb) closeSharedSqlite(this.db);
  }
}
