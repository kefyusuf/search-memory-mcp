#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { KnowledgeIndex } from "../build/knowledge/index-store.js";
import { scoreQuery, summarize, validateFixture } from "./qualification-metrics.mjs";

const args = process.argv.slice(2);
assert(
  args.length === 2 && args[0] === "--split" && ["tuning", "held-out"].includes(args[1]),
  "Usage: node scripts/eval-standalone.mjs --split tuning|held-out",
);
const bytes = readFileSync(new URL("../evals/standalone/v1.json", import.meta.url));
const fixture = JSON.parse(bytes);
validateFixture(fixture);
const index = new KnowledgeIndex(":memory:", { enableEmbeddings: false });
const rows = [];
try {
  for (const doc of fixture.documents) index.ingest({ ...doc, category: "qualification" });
  for (const query of fixture.queries.filter((row) => row.split === args[1])) {
    rows.push(scoreQuery(query, await index.search(query.query, 5), fixture.documents));
  }
} finally {
  index.close();
}
assert.equal(
  rows.reduce((sum, row) => sum + row.attributionErrors.length, 0),
  0,
  "Invalid source attribution",
);
console.log(
  JSON.stringify(
    {
      reportVersion: 1,
      fixtureVersion: fixture.version,
      fixtureSha256: createHash("sha256").update(bytes).digest("hex"),
      mode: "fts-only-no-model-no-network",
      split: args[1],
      runtime: { node: process.version, platform: process.platform, arch: process.arch },
      summary: summarize(rows),
      groups: Object.fromEntries(
        [...new Set(rows.map((row) => row.group))].map((group) => [
          group,
          summarize(rows.filter((row) => row.group === group)),
        ]),
      ),
      cases: rows,
      unverified: [
        "real-hybrid-quality",
        "model-download-inference-offline-restart",
        "cold-warm-latency-and-memory",
        "generated-answer-citation-entailment",
      ],
    },
    null,
    2,
  ),
);
