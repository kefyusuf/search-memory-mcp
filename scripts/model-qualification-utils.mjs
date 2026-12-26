import assert from "node:assert/strict";

export function assertEmbedding(vector, dimensions) {
  assert(Array.isArray(vector) && vector.length === dimensions, "Missing or incorrect embedding dimensions");
  assert(vector.every(Number.isFinite), "Non-finite embedding");
  const norm = Math.sqrt(vector.reduce((sum, item) => sum + item * item, 0));
  assert(Math.abs(norm - 1) < 0.01, "Embedding is not normalized");
}

export function assertVectorCoverage(stats) {
  assert(
    stats.chunkCount > 0 && stats.vectorCount === stats.chunkCount,
    "Hybrid silently degraded or incomplete embedding writes",
  );
}

export function parseModelArgs(args) {
  const options = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    assert(
      ["--stage", "--cache-dir", "--repo"].includes(key) &&
        !options.has(key) &&
        args[i + 1] &&
        !args[i + 1].startsWith("--"),
      "Usage: qualify-model.mjs --stage online|offline --cache-dir <directory> [--repo <manifest-repo>]",
    );
    options.set(key, args[i + 1]);
  }
  assert(
    ["online", "offline"].includes(options.get("--stage")) && options.has("--cache-dir"),
    "Explicit stage/cache required",
  );
  return {
    stage: options.get("--stage"),
    cacheDir: options.get("--cache-dir"),
    repo: options.get("--repo") ?? "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
  };
}
