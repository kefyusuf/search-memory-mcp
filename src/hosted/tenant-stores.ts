import type Database from "better-sqlite3";
import { assertRequestContext, InvocationError, type RequestContext } from "../runtime/request-context.js";
import { SessionMemory } from "../memory/session-memory.js";
import { closeSharedSqlite, openSharedSqlite, serializeScopeKey } from "../storage/sqlite-handle.js";

export type TenantStoreCacheOptions = {
  appDbPath: string;
  /** Maximum simultaneously tracked tenant scopes in the LRU map. */
  maxStores?: number;
  /** Optional caller-owned shared SQLite handle; close() will not close it. */
  db?: Database.Database;
};

const DEFAULT_MAX_STORES = 64;

/**
 * Generic bounded LRU cache for context-free per-scope resources (such as
 * in-memory page caches). Never store per-request RequestContext objects or
 * long-lived SQLite handles here — eviction runs synchronously inside get()
 * and must not invalidate active async work.
 */
export class ScopeCache<T> {
  private readonly entries = new Map<string, T>();
  private readonly maxEntries: number;

  constructor(options: { maxEntries: number; onClose?: (item: T) => void }) {
    if (!Number.isSafeInteger(options.maxEntries) || options.maxEntries <= 0)
      throw new InvocationError("invalid_scope_cache");
    this.maxEntries = options.maxEntries;
    this.onClose =
      options.onClose ??
      (() => {
        /* default no-op close */
      });
  }

  private readonly onClose: (item: T) => void;

  get size(): number {
    return this.entries.size;
  }

  get(key: string, factory: () => T): T {
    const existing = this.entries.get(key);
    if (existing) {
      this.entries.delete(key);
      this.entries.set(key, existing);
      return existing;
    }
    const item = factory();
    this.entries.set(key, item);
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      try {
        this.onClose(oldest as T);
      } catch {
        /* already closed */
      }
    }
    return item;
  }

  closeAll(): void {
    for (const item of this.entries.values()) {
      try {
        this.onClose(item);
      } catch {
        /* already closed */
      }
    }
    this.entries.clear();
  }
}

/**
 * Hosted SessionMemory factory backed by a single shared SQLite handle.
 *
 * Each call to `memoryFor(context)` returns a lightweight per-request facade
 * bound to that caller's active RequestContext (so deadlines, AbortSignals,
 * and per-principal permissions are never pinned across requests), while
 * sharing one underlying SQLite connection so scope eviction never closes a
 * handle out from under in-flight operations.
 */
export class TenantStoreCache {
  private readonly db: Database.Database;
  private readonly ownsDb: boolean;
  private readonly scopes = new Map<string, true>();
  private readonly maxStores: number;

  constructor(private readonly options: TenantStoreCacheOptions) {
    const max = options.maxStores ?? DEFAULT_MAX_STORES;
    if (!Number.isSafeInteger(max) || max <= 0) throw new InvocationError("invalid_tenant_store_cache");
    this.maxStores = max;
    this.ownsDb = !options.db;
    this.db = options.db ?? openSharedSqlite(options.appDbPath);
  }

  get size(): number {
    return this.scopes.size;
  }

  memoryFor(context: RequestContext): SessionMemory {
    if (context?.mode !== "hosted") throw new InvocationError("invalid_context");
    assertRequestContext(context);
    const key = serializeScopeKey(context.tenantId, context.workspaceId);
    if (this.scopes.has(key)) {
      this.scopes.delete(key);
    }
    this.scopes.set(key, true);
    while (this.scopes.size > this.maxStores) {
      const oldestKey = this.scopes.keys().next().value;
      if (oldestKey === undefined) break;
      this.scopes.delete(oldestKey);
    }
    return new SessionMemory(this.options.appDbPath, { context, db: this.db });
  }

  close(): void {
    this.scopes.clear();
    if (this.ownsDb) closeSharedSqlite(this.db);
  }
}
