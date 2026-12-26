#!/usr/bin/env node
import { execFileSync } from "node:child_process";

// Run the same owned-data exercise in a source build or the candidate container.
const exercise = `
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
const dir = mkdtempSync(join(tmpdir(), "search-memory-recovery-smoke-"));
process.env.HF_HOME = join(dir, "models");
process.env.HF_HUB_OFFLINE = "1";
process.env.TRANSFORMERS_OFFLINE = "1";
const [{default: Database}, {SQLiteVectorStore}, {KnowledgeIndex}, {SessionMemory}, {EntityGraph}, {runLocalSqliteMigrations}] = await Promise.all([
  import("better-sqlite3"), import("./build/cache/sqlite-store.js"), import("./build/knowledge/index-store.js"),
  import("./build/memory/session-memory.js"), import("./build/graph/entity-graph.js"), import("./build/storage/sqlite-handle.js"),
]);
const handles = new Set();
const track = value => { handles.add(value); return value; };
const close = () => { for(const value of handles) { value.close(); handles.delete(value); } };
function cli(operation, source, destination) {
  const text = execFileSync(process.execPath, ["build/cli.js", operation, "--source", source, "--destination", destination, "--source-stopped", "--json"], {encoding:"utf8", timeout:15000, windowsHide:true});
  const report = JSON.parse(text);
  assert.equal(report.ok, true);
  assert.equal(report.operation, operation);
  assert.equal(report.schemaVersion, 1);
  assert.ok(report.bytes > 0);
  assert.ok(!text.includes(dir));
}
try {
  const source = join(dir, "source.db");
  const backup = join(dir, "backup.db");
  const restored = join(dir, "restored.db");
  const cache = track(new SQLiteVectorStore(source));
  const index = track(new KnowledgeIndex(source, {enableEmbeddings:false}));
  const memory = track(new SessionMemory(source));
  const graph = track(new EntityGraph(source));
  const note = memory.remember("Preserve this recovery fixture", {tags:["smoke"]});
  const doc = index.ingest({title:"Redis recovery", source:"fixture:recovery", content:"Redis recovery snapshot"});
  graph.indexDocument({docId:doc.id, title:doc.title, source:doc.source, content:doc.content});
  await index.flush();
  await cache.setContent("https://fixture.invalid/recovery", "Recovery cache fixture", "docs");
  const migration = track(new Database(source));
  runLocalSqliteMigrations(migration);
  close();
  cli("backup", source, backup);
  cli("restore", backup, restored);
  const recovered = track(new SessionMemory(restored));
  assert.deepEqual(recovered.get(note.id), note);
  const recoveredIndex = track(new KnowledgeIndex(restored, {enableEmbeddings:false}));
  assert.equal((await recoveredIndex.search("snapshot"))[0]?.docId, doc.id);
  assert.equal(track(new EntityGraph(restored)).docsForEntity("Redis")[0]?.docId, doc.id);
  const independent = recovered.remember("Independent restored write");
  assert.equal(track(new SessionMemory(source)).get(independent.id), null);
  assert.equal(existsSync(process.env.HF_HOME), false);
} finally {
  close();
  if(dirname(resolve(dir)) !== resolve(tmpdir())) throw new Error("Unsafe recovery smoke directory");
  rmSync(dir, {recursive:true, force:true, maxRetries:5, retryDelay:50});
}
`;

const image = process.env.SMOKE_DOCKER_IMAGE;
execFileSync(
  image ? "docker" : process.execPath,
  image
    ? ["run", "--rm", image, "node", "--input-type=module", "--eval", exercise]
    : ["--input-type=module", "--eval", exercise],
  {
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  },
);
console.log("Recovery smoke passed: CLI backup/restore, preserved data, independent writes and no model download.");
