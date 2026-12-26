import assert from "node:assert/strict";
import test from "node:test";
import { assertEmbedding, assertVectorCoverage, parseModelArgs } from "./model-qualification-utils.mjs";

test("real qualification refuses empty, malformed or unnormalized embedding output", () => {
  for (const value of [[], [NaN, 0], [Infinity, 0], [1], [2, 0]]) assert.throws(() => assertEmbedding(value, 2));
  assert.doesNotThrow(() => assertEmbedding([0.6, 0.8], 2));
});

test("successful inference cannot conceal missing native or persisted document vectors", () => {
  assert.throws(() => assertVectorCoverage({ chunkCount: 4, vectorCount: 0 }));
  assert.throws(() => assertVectorCoverage({ chunkCount: 4, vectorCount: 3 }));
  assert.throws(() => assertVectorCoverage({ chunkCount: 0, vectorCount: 0 }));
  assert.doesNotThrow(() => assertVectorCoverage({ chunkCount: 4, vectorCount: 4 }));
});

test("model downloads are an explicit stage with an explicit cache location", () => {
  for (const args of [
    [],
    ["--stage", "online"],
    ["--stage", "other", "--cache-dir", "cache"],
    ["--stage", "online", "--cache-dir", "cache", "--unknown", "yes"],
    ["--stage", "online", "--stage", "offline", "--cache-dir", "cache"],
  ])
    assert.throws(() => parseModelArgs(args));
  assert.deepEqual(parseModelArgs(["--stage", "offline", "--cache-dir", "cache"]), {
    stage: "offline",
    cacheDir: "cache",
    repo: "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
  });
});
