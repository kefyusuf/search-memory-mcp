#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve, relative } from "node:path";
import { performance } from "node:perf_hooks";
import { env, pipeline } from "@huggingface/transformers";
import { MODEL_MANIFEST } from "../build/cache/model-manifest.js";
import { resolvePinnedModelPath, modelPipelineOptions } from "../build/cache/pinned-model-path.js";
import { TransformersEmbeddingProvider } from "../build/cache/embedding.js";
import { KnowledgeIndex } from "../build/knowledge/index-store.js";
import { scoreQuery, summarize, validateFixture } from "./qualification-metrics.mjs";
import { assertEmbedding, assertVectorCoverage, parseModelArgs } from "./model-qualification-utils.mjs";

const options = parseModelArgs(process.argv.slice(2));
const implementation = Object.fromEntries(
  [
    ["runnerSha256", new URL(import.meta.url)],
    ["embeddingModuleSha256", new URL("../build/cache/embedding.js", import.meta.url)],
    ["manifestModuleSha256", new URL("../build/cache/model-manifest.js", import.meta.url)],
    ["loaderModuleSha256", new URL("../build/cache/pinned-model-path.js", import.meta.url)],
  ].map(([key, url]) => [key, createHash("sha256").update(readFileSync(url)).digest("hex")]),
);
const model = MODEL_MANIFEST.find((entry) => entry.repo === options.repo);
assert(model, "Repository must be in the pinned model manifest");
const cacheDir = resolve(options.cacheDir);
process.env.HF_HOME = cacheDir;
const modelDir = join(cacheDir, model.repo, model.revision);
const receiptFile = join(cacheDir, ".qualification", `${model.repo.replaceAll("/", "--")}--${model.revision}.json`);
env.cacheDir = cacheDir;
env.allowLocalModels = true;
env.allowRemoteModels = options.stage === "online";
env.useBrowserCache = false;
env.hfToken = null;
const realFetch = env.fetch;
let networkRequests = 0;
env.fetch = async (...args) => {
  networkRequests++;
  assert.equal(options.stage, "online", "Offline inference attempted a network request");
  return realFetch(...args);
};
// Also block direct fetches; the container run additionally uses --network none.
if (options.stage === "offline") globalThis.fetch = env.fetch;
let receipt;
if (options.stage === "online") {
  const response = await realFetch(
    `https://huggingface.co/api/models/${model.repo}/revision/${model.revision}?blobs=true`,
  );
  assert(response.ok, "Could not verify pinned model metadata");
  const metadata = await response.json();
  assert.equal(metadata.sha, model.revision);
  let license = metadata.cardData?.license;
  let licenseEvidence = { source: "pinned-model-card", repo: model.repo, revision: model.revision };
  const base = metadata.cardData?.base_model;
  if (!license && typeof base === "string") {
    const upstreamResponse = await realFetch(`https://huggingface.co/api/models/${base}`);
    assert(upstreamResponse.ok, "Could not inspect declared upstream model license");
    const upstream = await upstreamResponse.json();
    license = upstream.cardData?.license;
    licenseEvidence = { source: "declared-upstream-model-card", repo: base, revision: upstream.sha };
  }
  if (license) assert.equal(license.toLowerCase(), model.license.toLowerCase());
  else
    licenseEvidence = {
      source: "project-manifest-only",
      warning: "No license field in pinned or declared upstream model card",
    };
  receipt = {
    repo: model.repo,
    revision: metadata.sha,
    license: license ?? model.license,
    licenseEvidence,
    siblings: metadata.siblings.map((file) => ({ name: file.rfilename, lfs: file.lfs ?? null })),
  };
  mkdirSync(join(cacheDir, ".qualification"), { recursive: true });
  writeFileSync(receiptFile, JSON.stringify(receipt));
} else {
  receipt = JSON.parse(readFileSync(receiptFile, "utf8"));
  assert.equal(receipt.revision, model.revision);
  assert.equal(receipt.license.toLowerCase(), model.license.toLowerCase());
}
const rssBeforeInference = process.memoryUsage().rss;
const start = performance.now();
let inference;
let retrieval;
if (model.role === "embedding") {
  const provider = new TransformersEmbeddingProvider(model.repo);
  const vector = await provider.getEmbedding("This is a real model qualification probe.", { waitForModel: true });
  assertEmbedding(vector, model.embedding.dimensions);
  inference = {
    dimensions: vector.length,
    norm: Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)),
    modelLoadAndFirstInferenceMs: performance.now() - start,
    embeddingIdentity: provider.embeddingIdentity,
  };
  retrieval = await compareRetrieval(provider);
} else {
  const classifier = await pipeline(
    model.task,
    resolvePinnedModelPath(model.repo, model.revision),
    modelPipelineOptions(model.revision),
  );
  try {
    const input =
      model.role === "translation" ? translationInput(model.repo) : "Database connection pooling reuses connections.";
    const output =
      model.role === "intent"
        ? await classifier(input, ["database", "sports"])
        : model.role === "translation"
          ? await classifier(input, { max_new_tokens: 24 })
          : model.role === "rerank"
            ? await classifier(input, { text_pair: "PgBouncer pools database connections." })
            : await classifier(input);
    assert(output && JSON.stringify(output).length > 2, "Empty inference output");
    if (model.role === "intent") assert(output.scores.length > 0 && output.scores.every(Number.isFinite));
    else if (model.role === "translation")
      assert(output.every((row) => typeof row.translation_text === "string" && row.translation_text.length > 0));
    else assert(output.every((row) => Number.isFinite(row.score)));
    inference = { input, output, modelLoadAndFirstInferenceMs: performance.now() - start };
  } finally {
    await classifier.dispose();
  }
}
const artifacts = [];
for (const name of walk(modelDir)) {
  const path = join(modelDir, name);
  const bytes = statSync(path).size;
  assert(bytes > 0, "Empty model artifact");
  const sha256 = await digest(path);
  const remote = receipt.siblings.find((file) => file.name === name.replaceAll("\\", "/"));
  assert(remote, `Artifact absent from pinned repository: ${name}`);
  if (remote.lfs?.sha256) assert.equal(sha256, remote.lfs.sha256, `Artifact checksum mismatch: ${name}`);
  artifacts.push({
    name: name.replaceAll("\\", "/"),
    bytes,
    sha256,
    remoteLfsChecksumVerified: Boolean(remote.lfs?.sha256),
  });
}
for (const name of model.requiredArtifacts)
  assert(
    artifacts.some((file) => file.name === name),
    `Missing manifest artifact: ${name}`,
  );
if (options.stage === "offline") assert.equal(networkRequests, 0);
console.log(
  JSON.stringify(
    {
      reportVersion: 1,
      stage: options.stage,
      implementation,
      model: {
        repo: model.repo,
        revision: model.revision,
        role: model.role,
        license: receipt.license,
        licenseEvidence: receipt.licenseEvidence,
      },
      runtime: { node: process.version, platform: process.platform, arch: process.arch, transformers: env.version },
      networkRequests,
      inference,
      retrieval,
      artifacts,
      resources: {
        rssBeforeInferenceBytes: rssBeforeInference,
        rssAfterBytes: process.memoryUsage().rss,
        processPeakRssKiB: process.resourceUsage().maxRSS,
        cacheBytes: artifacts.reduce((sum, file) => sum + file.bytes, 0),
      },
      limits: [
        "Process-cold model load; OS page cache is uncontrolled",
        "Embedding provider truncates input at 512 characters",
        "No generated-answer entailment test",
      ],
    },
    null,
    2,
  ),
);

async function compareRetrieval(provider) {
  const bytes = readFileSync(new URL("../evals/standalone/v1.json", import.meta.url));
  const fixture = JSON.parse(bytes);
  validateFixture(fixture);
  const reports = {};
  for (const mode of ["fts", "hybrid"]) {
    const index = new KnowledgeIndex(":memory:", {
      enableEmbeddings: mode === "hybrid",
      ...(mode === "hybrid" ? { embeddingProvider: provider } : {}),
    });
    const ingestStart = performance.now();
    const cases = [];
    try {
      for (const doc of fixture.documents) index.ingest({ ...doc, category: "qualification" });
      await index.flush();
      const stats = index.getStats();
      if (mode === "hybrid") assertVectorCoverage(stats);
      const ingestMs = performance.now() - ingestStart;
      for (const query of fixture.queries) {
        const durations = [];
        let hits;
        for (let repeat = 0; repeat < 4; repeat++) {
          const queryStart = performance.now();
          const current = await index.search(
            query.query,
            5,
            mode === "hybrid"
              ? {
                  embed: async (text) => {
                    const vector = await provider.getEmbedding(text, { waitForModel: true });
                    assertEmbedding(vector, model.embedding.dimensions);
                    return vector;
                  },
                }
              : undefined,
          );
          durations.push(performance.now() - queryStart);
          if (mode === "hybrid")
            assert(
              current.some((hit) => hit.matchedBy !== "fts"),
              "Hybrid silently degraded to FTS",
            );
          if (!hits) hits = current;
          else
            assert.deepEqual(
              current.map((hit) => hit.source),
              hits.map((hit) => hit.source),
              "Unstable repeated ranking",
            );
        }
        const scored = scoreQuery(query, hits, fixture.documents);
        assert.equal(scored.attributionErrors.length, 0);
        cases.push({
          ...scored,
          matchedBy: hits.map((hit) => hit.matchedBy),
          firstQueryMs: durations[0],
          warmMedianMs: durations.slice(1).sort((a, b) => a - b)[1],
        });
      }
      reports[mode] = {
        stats,
        ingestMs,
        splits: Object.fromEntries(
          ["tuning", "held-out"].map((split) => [
            split,
            {
              summary: summarize(cases.filter((row) => row.split === split)),
              cases: cases.filter((row) => row.split === split),
            },
          ]),
        ),
      };
    } finally {
      index.close();
    }
  }
  return {
    fixtureVersion: fixture.version,
    fixtureSha256: createHash("sha256").update(bytes).digest("hex"),
    modes: reports,
  };
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    assert(!entry.isSymbolicLink(), "Model cache must not contain symlinks");
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path).map((name) => join(entry.name, name)) : [relative(dir, path)];
  });
}
async function digest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
function translationInput(repo) {
  const language = repo.match(/opus-mt-(\w+)-en$/)?.[1];
  return {
    tr: "Veritabanı bağlantısı yeniden kullanılır.",
    de: "Die Datenbankverbindung wird wiederverwendet.",
    fr: "La connexion est réutilisée.",
    es: "La conexión se reutiliza.",
    it: "La connessione viene riutilizzata.",
    nl: "De verbinding wordt opnieuw gebruikt.",
    ru: "Соединение используется повторно.",
    zh: "数据库连接被重用。",
    ja: "接続が再利用されます。",
    ar: "يتم إعادة استخدام الاتصال.",
  }[language];
}
