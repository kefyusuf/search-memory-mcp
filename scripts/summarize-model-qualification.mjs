#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MODEL_MANIFEST } from "../build/cache/model-manifest.js";

const args = process.argv.slice(2);
assert(
  args.length === 4 && args[0] === "--reports-dir" && args[2] === "--output",
  "Usage: summarize-model-qualification.mjs --reports-dir <directory> --output <new-json-file>",
);
const pairs = MODEL_MANIFEST.map((model) => {
  const slug = model.repo.replaceAll("/", "--");
  const online = JSON.parse(readFileSync(join(args[1], `259-model-${slug}-final-online.json`), "utf8"));
  const offline = JSON.parse(readFileSync(join(args[1], `259-model-${slug}-final-offline.json`), "utf8"));
  for (const [stage, report] of [
    ["online", online],
    ["offline", offline],
  ]) {
    assert.equal(report.stage, stage);
    assert.equal(report.model.repo, model.repo);
    assert.equal(report.model.revision, model.revision);
    assert.equal(report.model.license.toLowerCase(), model.license.toLowerCase());
    for (const name of model.requiredArtifacts)
      assert(report.artifacts.some((file) => file.name === name && file.bytes > 0));
    for (const file of report.artifacts.filter((file) => file.name.endsWith(".onnx")))
      assert(file.remoteLfsChecksumVerified);
  }
  assert.equal(offline.networkRequests, 0);
  assert.deepEqual(offline.implementation, online.implementation, "Code changed between paired runs");
  const artifacts = (report) =>
    report.artifacts
      .map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 }))
      .sort((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual(artifacts(offline), artifacts(online), "Artifact identity changed on offline restart");
  if (model.role === "embedding") {
    assert.equal(online.inference.embeddingIdentity, offline.inference.embeddingIdentity);
    for (const mode of ["fts", "hybrid"]) {
      for (const split of ["tuning", "held-out"]) {
        const a = online.retrieval.modes[mode].splits[split];
        const b = offline.retrieval.modes[mode].splits[split];
        assert.deepEqual(b.summary, a.summary);
        assert.deepEqual(
          b.cases.map((row) => row.retrievedSources),
          a.cases.map((row) => row.retrievedSources),
        );
      }
    }
  }
  return {
    model: online.model,
    artifacts: online.artifacts,
    implementation: online.implementation,
    online: {
      runtime: online.runtime,
      inference: online.inference,
      resources: online.resources,
      loaderNetworkRequests: online.networkRequests,
    },
    offline: {
      runtime: offline.runtime,
      inference: offline.inference,
      resources: offline.resources,
      loaderNetworkRequests: offline.networkRequests,
      isolation: "Docker --network none; read-only model cache; fresh container per model",
    },
    ...(model.role === "embedding" ? { retrieval: { online: online.retrieval, offline: offline.retrieval } } : {}),
  };
});
writeFileSync(
  args[3],
  `${JSON.stringify(
    {
      evidenceVersion: 1,
      recordedAt: new Date().toISOString(),
      models: pairs,
      limitations: [
        "Small project-authored corpus, not a general benchmark",
        "Shared host and uncontrolled OS page cache; latency is diagnostic",
        "Non-embedding model outputs prove inference shape/readiness, not translation or classifier quality",
        "Model evidence is separate from actual application compatibility",
      ],
    },
    null,
    2,
  )}\n`,
  { flag: "wx" },
);
console.log(`Verified paired online/offline evidence for ${pairs.length} pinned models.`);
