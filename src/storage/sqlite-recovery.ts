import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { link, lstat, mkdtemp, open, realpath, rm, stat, type FileHandle } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { checkSqliteIntegrity, DEFAULT_BUSY_TIMEOUT_MS, LOCAL_SCHEMA_VERSION } from "./sqlite-handle.js";
import { RecoveryError } from "./recovery-error.js";

export interface RecoveryRequest {
  operation: "backup" | "restore";
  source: string;
  destination: string;
  sourceStopped?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: { totalPages: number; remainingPages: number }) => void;
}

export interface RecoveryReport {
  schemaVersion: 1;
  operation: "backup" | "restore";
  ok: true;
  databaseSchemaVersion: number;
  bytes: number;
  directorySynced: boolean;
  warnings: string[];
}

const requiredColumns: Record<string, string[]> = {
  session_notes: ["id", "text", "topic", "tags", "session", "timestamp", "execution_mode", "tenant_id", "workspace_id"],
  knowledge_docs: [
    "id",
    "source",
    "title",
    "category",
    "content",
    "chunk_count",
    "timestamp",
    "execution_mode",
    "tenant_id",
    "workspace_id",
  ],
  knowledge_chunks: ["id", "doc_id", "chunk_index", "text", "timestamp", "embedding_identity"],
  knowledge_chunks_fts: ["chunk_id", "doc_id", "text"],
  graph_entities: ["id", "name", "mention_count", "execution_mode", "tenant_id", "workspace_id"],
  graph_docs: ["doc_id", "source", "title", "timestamp", "execution_mode", "tenant_id", "workspace_id"],
  graph_doc_entities: ["doc_id", "entity_id", "count", "execution_mode", "tenant_id", "workspace_id"],
  content_cache: [
    "url",
    "content",
    "category",
    "timestamp",
    "published_at",
    "execution_mode",
    "tenant_id",
    "workspace_id",
  ],
  semantic_cache_metadata: [
    "id",
    "metadata",
    "timestamp",
    "entry_id",
    "namespace",
    "embedding_identity",
    "execution_mode",
    "tenant_id",
    "workspace_id",
  ],
  vector_cache_fallback: [
    "id",
    "vector",
    "metadata",
    "timestamp",
    "entry_id",
    "namespace",
    "embedding_identity",
    "execution_mode",
    "tenant_id",
    "workspace_id",
  ],
};

function abortIfNeeded(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new RecoveryError("cancelled");
}

function errno(error: unknown, code: string): boolean {
  return error !== null && typeof error === "object" && "code" in error && error.code === code;
}

async function requireVacantDestination(destination: string): Promise<void> {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    try {
      await lstat(`${destination}${suffix}`);
    } catch (error) {
      if (errno(error, "ENOENT")) continue;
      throw error;
    }
    throw new RecoveryError("destination_exists");
  }
}

function validateDatabase(db: Database.Database): void {
  try {
    if (Number(db.pragma("user_version", { simple: true })) !== LOCAL_SCHEMA_VERSION) {
      throw new RecoveryError("unsupported_schema");
    }
    for (const [table, required] of Object.entries(requiredColumns)) {
      const row = db.prepare("SELECT type FROM sqlite_schema WHERE name = ?").get(table) as
        | { type: string }
        | undefined;
      const columns = new Set((db.pragma(`table_info(${table})`) as Array<{ name: string }>).map(({ name }) => name));
      if (row?.type !== "table" || required.some((name) => !columns.has(name))) {
        throw new RecoveryError("unsupported_schema");
      }
    }
    const hasVectors = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE name IN ('knowledge_chunks_vec', 'semantic_cache_vec') LIMIT 1")
      .get();
    if (hasVectors) {
      try {
        sqliteVec.load(db);
      } catch {
        throw new RecoveryError("vector_unavailable");
      }
    }
    if (!checkSqliteIntegrity(db).ok || db.prepare("SELECT 1 FROM pragma_foreign_key_check LIMIT 1").get()) {
      throw new RecoveryError("invalid_database");
    }
  } catch (error) {
    if (error instanceof RecoveryError) throw error;
    throw new RecoveryError("invalid_database");
  }
}

async function syncDirectory(path: string): Promise<boolean> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(path, "r");
    await handle.sync();
    return true;
  } catch {
    return false;
  } finally {
    try {
      await handle?.close();
    } catch {
      /* Directory sync remains best effort. */
    }
  }
}

/** Publish only a validated standalone copy; never migrate or replace a source/live database. */
export async function recoverDatabase(request: RecoveryRequest): Promise<RecoveryReport> {
  if (request.sourceStopped !== true) throw new RecoveryError("confirmation_required");
  abortIfNeeded(request.signal);
  const warnings: string[] = [];
  let reader: Database.Database | undefined;
  let stagingDirectory: string | undefined;
  let stagingParent: string | undefined;
  const cancel = () => {
    if (reader?.open) {
      try {
        reader.close();
      } catch {
        /* Progress also observes cancellation. */
      }
    }
  };
  request.signal?.addEventListener("abort", cancel, { once: true });
  try {
    let source: string;
    let sourceLinks: number;
    try {
      source = await realpath(resolve(request.source));
      const sourceInfo = await stat(source);
      if (!sourceInfo.isFile()) throw new RecoveryError("invalid_source");
      sourceLinks = sourceInfo.nlink;
    } catch {
      throw new RecoveryError("invalid_source");
    }
    const parent = await realpath(dirname(resolve(request.destination)));
    const destination = join(parent, basename(resolve(request.destination)));
    if (/-(wal|shm|journal)$/i.test(destination)) throw new RecoveryError("unsafe_destination");
    await requireVacantDestination(destination);
    if (sourceLinks > 1) throw new RecoveryError("ambiguous_source");
    abortIfNeeded(request.signal);
    try {
      reader = new Database(source, { readonly: true, fileMustExist: true, timeout: DEFAULT_BUSY_TIMEOUT_MS });
      reader.pragma("query_only = ON");
      reader.pragma("trusted_schema = OFF");
    } catch {
      throw new RecoveryError("invalid_database");
    }
    validateDatabase(reader);
    stagingParent = parent;
    stagingDirectory = await mkdtemp(join(parent, ".search-memory-recovery-"));
    const stagingFile = join(stagingDirectory, "snapshot.db");
    const progress = await reader.backup(stagingFile, {
      progress: (info) => {
        abortIfNeeded(request.signal);
        request.onProgress?.(info);
        abortIfNeeded(request.signal);
        return 100; // Preserve the library's default batch size; the binding types require a number.
      },
    });
    abortIfNeeded(request.signal);
    if (progress.remainingPages !== 0) throw new RecoveryError("operation_failed");
    const copy = new Database(stagingFile, { fileMustExist: true, timeout: DEFAULT_BUSY_TIMEOUT_MS });
    try {
      copy.pragma("trusted_schema = OFF");
      if (String(copy.pragma("journal_mode = DELETE", { simple: true })).toLowerCase() !== "delete") {
        throw new RecoveryError("invalid_database");
      }
      validateDatabase(copy);
    } finally {
      copy.close();
    }
    const file = await open(stagingFile, "r+");
    let bytes: number;
    try {
      await file.chmod(0o600);
      await file.sync();
      bytes = (await file.stat()).size;
    } finally {
      await file.close();
    }
    abortIfNeeded(request.signal);
    await requireVacantDestination(destination);
    abortIfNeeded(request.signal);
    try {
      await link(stagingFile, destination);
    } catch (error) {
      if (errno(error, "EEXIST")) throw new RecoveryError("destination_exists");
      throw new RecoveryError("publication_failed");
    }
    // link() is the commit point. After it succeeds, never remove the published file.
    const directorySynced = await syncDirectory(parent);
    if (!directorySynced) warnings.push("directory_sync_unavailable");
    return {
      schemaVersion: 1,
      operation: request.operation,
      ok: true,
      databaseSchemaVersion: LOCAL_SCHEMA_VERSION,
      bytes,
      directorySynced,
      warnings,
    };
  } catch (error) {
    if (error instanceof RecoveryError) {
      throw new RecoveryError(error.code, warnings);
    }
    throw new RecoveryError(request.signal?.aborted ? "cancelled" : "operation_failed", warnings);
  } finally {
    request.signal?.removeEventListener("abort", cancel);
    if (reader?.open) {
      try {
        reader.close();
      } catch {
        warnings.push("source_close_failed");
      }
    }
    if (stagingDirectory) {
      if (
        dirname(stagingDirectory) !== stagingParent ||
        !basename(stagingDirectory).startsWith(".search-memory-recovery-")
      ) {
        warnings.push("staging_cleanup_failed");
      } else {
        try {
          await rm(stagingDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
        } catch {
          warnings.push("staging_cleanup_failed");
        }
      }
    }
  }
}
