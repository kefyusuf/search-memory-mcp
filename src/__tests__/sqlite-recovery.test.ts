import { afterEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import {
  existsSync,
  copyFileSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SQLiteVectorStore } from "../cache/sqlite-store.js";
import { KnowledgeIndex } from "../knowledge/index-store.js";
import { SessionMemory } from "../memory/session-memory.js";
import { EntityGraph } from "../graph/entity-graph.js";
import { runLocalSqliteMigrations } from "../storage/sqlite-handle.js";
import { recoverDatabase } from "../storage/sqlite-recovery.js";

vi.mock("../cache/embedding.js", () => ({
  TransformersEmbeddingProvider: class {
    async getEmbedding() {
      return [1, ...Array(383).fill(0)];
    }
  },
}));

const directories: string[] = [];
const links: string[] = [];
const handles = new Set<{ close(): void }>();
const track = <T extends { close(): void }>(handle: T): T => {
  handles.add(handle);
  return handle;
};
function closeAll() {
  for (const handle of handles) {
    handle.close();
    handles.delete(handle);
  }
}
afterEach(() => {
  closeAll();
  for (const path of links.splice(0)) {
    if (!lstatSync(path).isSymbolicLink()) throw new Error("Expected owned fixture link");
    if (process.platform === "win32") rmdirSync(path);
    else unlinkSync(path);
  }
  for (const dir of directories.splice(0)) {
    if (dirname(resolve(dir)) !== resolve(tmpdir())) throw new Error("Unsafe recovery fixture directory");
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

function directory() {
  const dir = mkdtempSync(join(tmpdir(), "search-memory-recovery-test-"));
  directories.push(dir);
  return dir;
}

function stores(path: string) {
  return {
    cache: track(new SQLiteVectorStore(path)),
    index: track(new KnowledgeIndex(path)),
    memory: track(new SessionMemory(path)),
    graph: track(new EntityGraph(path)),
  };
}

async function fixture() {
  const dir = directory();
  const source = join(dir, "source.db");
  const data = stores(source);
  const vector = [1, ...Array(383).fill(0)];
  const note = data.memory.remember("Keep this recovery note", { tags: ["owned-fixture"], session: "recovery" });
  const doc = data.index.ingest({ content: "Redis cache expiration", title: "Redis", source: "fixture:redis" });
  data.graph.indexDocument({ docId: doc.id, title: doc.title, source: doc.source, content: doc.content });
  await data.index.flush();
  await data.cache.setContent("https://fixture.invalid/cache", "Cached fixture content", "docs");
  await data.cache.add("fixture-vector", vector, { query: "Redis", results: [], timestamp: 1, namespace: "recovery" });
  const migration = track(new Database(source));
  runLocalSqliteMigrations(migration);
  return { dir, source, data, note, doc, vector };
}

describe("safe SQLite recovery", () => {
  it("includes committed WAL data rather than copying only the main file", async () => {
    const f = await fixture();
    const writer = track(new Database(f.source));
    writer.pragma("wal_checkpoint(TRUNCATE)");
    const oldReader = track(new Database(f.source, { readonly: true }));
    oldReader.exec("BEGIN");
    oldReader.prepare("SELECT COUNT(*) FROM session_notes").get();
    const note = f.data.memory.remember("Committed only in WAL");
    const incomplete = join(f.dir, "main-only.db");
    copyFileSync(f.source, incomplete);
    const negative = track(new Database(incomplete, { readonly: true }));
    expect(negative.prepare("SELECT id FROM session_notes WHERE id = ?").get(note.id)).toBeUndefined();
    const destination = join(f.dir, "wal-backup.db");
    await recoverDatabase({ operation: "backup", source: f.source, destination, sourceStopped: true });
    const verified = track(new Database(destination, { readonly: true }));
    expect(verified.prepare("SELECT text FROM session_notes WHERE id = ?").get(note.id)).toEqual({ text: note.text });
    oldReader.exec("ROLLBACK");
  });
  it("round-trips notes, chunks, vectors and entity links into an independent new database", async () => {
    const f = await fixture();
    const backup = join(f.dir, "backup.db");
    const restored = join(f.dir, "restored.db");
    const result = await recoverDatabase({
      operation: "backup",
      source: f.source,
      destination: backup,
      sourceStopped: true,
    });
    expect(result).toMatchObject({ schemaVersion: 1, operation: "backup", ok: true, databaseSchemaVersion: 2 });
    expect(result.bytes).toBeGreaterThan(0);
    f.data.memory.delete(f.note.id);
    const later = f.data.memory.remember("Written after the snapshot");
    await recoverDatabase({ operation: "restore", source: backup, destination: restored, sourceStopped: true });
    const recovered = stores(restored);
    expect(recovered.memory.get(f.note.id)).toEqual(f.note);
    expect(recovered.memory.get(later.id)).toBeNull();
    expect(recovered.index.listDocs().map((doc) => doc.id)).toEqual([f.doc.id]);
    expect((await recovered.index.search("expiration"))[0]?.docId).toBe(f.doc.id);
    expect(recovered.index.getStats().vectorCount).toBe(1);
    expect(recovered.graph.docsForEntity("Redis")[0]?.docId).toBe(f.doc.id);
    expect((await recovered.cache.getContent("https://fixture.invalid/cache"))?.content).toBe("Cached fixture content");
    expect((await recovered.cache.search(f.vector, 1, "recovery"))[0]?.id).toBe("fixture-vector");
    recovered.memory.remember("Independent restored note");
    expect(f.data.memory.list().map((note) => note.text)).not.toContain("Independent restored note");
    expect(readdirSync(f.dir).filter((name) => name.startsWith(".search-memory-recovery-"))).toEqual([]);
  });

  it("requires an explicit quiescence acknowledgement before touching files", async () => {
    const dir = directory();
    await expect(
      recoverDatabase({ operation: "backup", source: join(dir, "missing.db"), destination: join(dir, "out.db") }),
    ).rejects.toMatchObject({ code: "confirmation_required" });
    expect(readdirSync(dir)).toEqual([]);
  });

  it("does not create a missing source or accept a directory as a database", async () => {
    const dir = directory();
    for (const source of [join(dir, "missing.db"), dir]) {
      await expect(
        recoverDatabase({ operation: "backup", source, destination: join(dir, "out.db"), sourceStopped: true }),
      ).rejects.toMatchObject({ code: "invalid_source" });
    }
    expect(readdirSync(dir)).toEqual([]);
  });

  it("does not touch files if cancellation was already requested", async () => {
    const dir = directory();
    const controller = new AbortController();
    controller.abort();
    await expect(
      recoverDatabase({
        operation: "backup",
        source: join(dir, "missing.db"),
        destination: join(dir, "out.db"),
        sourceStopped: true,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: "cancelled" });
    expect(readdirSync(dir)).toEqual([]);
  });

  it("rejects an unrelated SQLite file even if its user_version matches", async () => {
    const dir = directory();
    const source = join(dir, "unrelated.db");
    const db = track(new Database(source));
    db.pragma("user_version = 2");
    await expect(
      recoverDatabase({ operation: "restore", source, destination: join(dir, "out.db"), sourceStopped: true }),
    ).rejects.toMatchObject({ code: "unsupported_schema" });
    expect(existsSync(join(dir, "out.db"))).toBe(false);
  });

  it.each(["backup", "restore"] as const)(
    "%s refuses existing files and source hard-link aliases",
    async (operation) => {
      const f = await fixture();
      const occupied = join(f.dir, "occupied.db");
      const sentinel = Buffer.from("Do not overwrite");
      writeFileSync(occupied, sentinel);
      await expect(
        recoverDatabase({ operation, source: f.source, destination: occupied, sourceStopped: true }),
      ).rejects.toMatchObject({ code: "destination_exists" });
      expect(readFileSync(occupied)).toEqual(sentinel);
      const alias = join(f.dir, "alias.db");
      linkSync(f.source, alias);
      await expect(
        recoverDatabase({ operation, source: f.source, destination: alias, sourceStopped: true }),
      ).rejects.toMatchObject({ code: "destination_exists" });
    },
  );

  it("refuses source journal paths even when they do not exist", async () => {
    const f = await fixture();
    closeAll();
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      await expect(
        recoverDatabase({
          operation: "backup",
          source: f.source,
          destination: `${f.source}${suffix}`,
          sourceStopped: true,
        }),
      ).rejects.toMatchObject({ code: "unsafe_destination" });
    }
  });

  it("rejects a multiply hard-linked source before choosing an ambiguous WAL pathname", async () => {
    const f = await fixture();
    closeAll();
    const alias = join(f.dir, "source-hardlink.db");
    const destination = join(f.dir, "ambiguous-backup.db");
    linkSync(f.source, alias);
    await expect(
      recoverDatabase({ operation: "backup", source: alias, destination, sourceStopped: true }),
    ).rejects.toMatchObject({ code: "ambiguous_source" });
    expect(existsSync(destination)).toBe(false);
    expect(existsSync(`${alias}-wal`)).toBe(false);
  });

  it("rejects direct and directory-link aliases, dangling links and orphaned destination sidecars", async () => {
    const f = await fixture();
    await expect(
      recoverDatabase({ operation: "restore", source: f.source, destination: f.source, sourceStopped: true }),
    ).rejects.toMatchObject({ code: "destination_exists" });
    const alias = join(f.dir, "parent-alias");
    symlinkSync(f.dir, alias, process.platform === "win32" ? "junction" : "dir");
    links.push(alias);
    await expect(
      recoverDatabase({
        operation: "backup",
        source: f.source,
        destination: join(alias, "source.db"),
        sourceStopped: true,
      }),
    ).rejects.toMatchObject({ code: "destination_exists" });
    const dangling = join(f.dir, "dangling.db");
    symlinkSync(join(f.dir, "absent-folder"), dangling, process.platform === "win32" ? "junction" : "dir");
    links.push(dangling);
    await expect(
      recoverDatabase({ operation: "restore", source: f.source, destination: dangling, sourceStopped: true }),
    ).rejects.toMatchObject({ code: "destination_exists" });
    const destination = join(f.dir, "sidecar-target.db");
    writeFileSync(`${destination}-wal`, "Existing journal must survive");
    await expect(
      recoverDatabase({ operation: "restore", source: f.source, destination, sourceStopped: true }),
    ).rejects.toMatchObject({ code: "destination_exists" });
    expect(readFileSync(`${destination}-wal`, "utf8")).toBe("Existing journal must survive");
    expect(existsSync(destination)).toBe(false);
  });

  it("rejects foreign-key violations without modifying the source", async () => {
    const f = await fixture();
    const writer = track(new Database(f.source));
    writer.pragma("foreign_keys = OFF");
    writer
      .prepare("INSERT INTO knowledge_chunks(id, doc_id, chunk_index, text, timestamp) VALUES (?, ?, 0, ?, 1)")
      .run("orphan", "missing-document", "Broken reference");
    const destination = join(f.dir, "invalid-fk.db");
    await expect(
      recoverDatabase({ operation: "backup", source: f.source, destination, sourceStopped: true }),
    ).rejects.toMatchObject({ code: "invalid_database" });
    expect(writer.prepare("SELECT doc_id FROM knowledge_chunks WHERE id = 'orphan'").get()).toEqual({
      doc_id: "missing-document",
    });
    expect(existsSync(destination)).toBe(false);
  });

  it("never publishes a partial destination when the copying process exits abruptly", async () => {
    const f = await fixture();
    const destination = join(f.dir, "interrupted.db");
    const moduleUrl = pathToFileURL(resolve("src/storage/sqlite-recovery.ts")).href;
    const code = `const { recoverDatabase } = await import(${JSON.stringify(moduleUrl)}); await recoverDatabase({operation:"backup", source:${JSON.stringify(f.source)}, destination:${JSON.stringify(destination)}, sourceStopped:true, onProgress:()=>process.exit(77)});`;
    let exitStatus: unknown;
    try {
      execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", code], {
        timeout: 15000,
        stdio: "pipe",
        windowsHide: true,
      });
    } catch (error) {
      exitStatus = (error as { status?: number }).status;
    }
    expect(exitStatus).toBe(77);
    expect(existsSync(destination)).toBe(false);
    expect(readdirSync(f.dir).some((name) => name.startsWith(".search-memory-recovery-"))).toBe(true);
    expect(f.data.memory.get(f.note.id)).toEqual(f.note);
  });

  it("rejects corruption and newer schemas without repairing the source or publishing a target", async () => {
    const f = await fixture();
    closeAll();
    const bad = join(f.dir, "broken.db");
    writeFileSync(bad, readFileSync(f.source));
    truncateSync(bad, 100);
    const before = readFileSync(bad);
    const destination = join(f.dir, "out.db");
    await expect(
      recoverDatabase({ operation: "restore", source: bad, destination, sourceStopped: true }),
    ).rejects.toMatchObject({ code: "invalid_database" });
    expect(readFileSync(bad)).toEqual(before);
    const future = track(new Database(f.source));
    future.pragma("user_version = 999");
    await expect(
      recoverDatabase({ operation: "restore", source: f.source, destination, sourceStopped: true }),
    ).rejects.toMatchObject({ code: "unsupported_schema" });
    expect(future.pragma("user_version", { simple: true })).toBe(999);
    expect(existsSync(destination)).toBe(false);
  });

  it("does not overwrite a destination created while the snapshot is copying", async () => {
    const f = await fixture();
    const destination = join(f.dir, "racing.db");
    let created = false;
    await expect(
      recoverDatabase({
        operation: "backup",
        source: f.source,
        destination,
        sourceStopped: true,
        onProgress: () => {
          if (!created) {
            writeFileSync(destination, "Race winner", { flag: "wx" });
            created = true;
          }
        },
      }),
    ).rejects.toMatchObject({ code: "destination_exists" });
    expect(readFileSync(destination, "utf8")).toBe("Race winner");
    expect(f.data.memory.get(f.note.id)).toEqual(f.note);
    expect(readdirSync(f.dir).filter((name) => name.startsWith(".search-memory-recovery-"))).toEqual([]);
  });

  it("cleans its partial snapshot on cancellation and callback failure", async () => {
    const f = await fixture();
    const destination = join(f.dir, "cancelled.db");
    const controller = new AbortController();
    await expect(
      recoverDatabase({
        operation: "backup",
        source: f.source,
        destination,
        sourceStopped: true,
        signal: controller.signal,
        onProgress: () => {
          controller.abort();
        },
      }),
    ).rejects.toMatchObject({ code: "cancelled" });
    await expect(
      recoverDatabase({
        operation: "backup",
        source: f.source,
        destination,
        sourceStopped: true,
        onProgress: () => {
          throw new Error("private-interruption-detail");
        },
      }),
    ).rejects.toMatchObject({ code: "operation_failed" });
    expect(existsSync(destination)).toBe(false);
    expect(readdirSync(f.dir).filter((name) => name.startsWith(".search-memory-recovery-"))).toEqual([]);
    expect(f.data.memory.get(f.note.id)).toEqual(f.note);
  });
});
