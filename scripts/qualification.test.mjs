import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { scoreQuery, validateFixture, summarize } from "./qualification-metrics.mjs";

const fixture = () => JSON.parse(readFileSync(new URL("../evals/standalone/v1.json", import.meta.url), "utf8"));

test("versioned bilingual fixture has separate tuning/held-out labels and exact evidence", () => {
  assert.doesNotThrow(() => validateFixture(fixture()));
});

test("unknown sources, duplicate queries and invalid evidence fail closed", () => {
  for (const mutate of [
    (data) => {
      data.queries[0].relevantSources = ["missing"];
    },
    (data) => {
      data.queries[1].query = data.queries[0].query;
    },
    (data) => {
      data.queries[0].evidence[0].quote = "invented citation";
    },
    (data) => {
      data.queries[0].split = "arbitrary";
    },
  ]) {
    const data = fixture();
    mutate(data);
    assert.throws(() => validateFixture(data));
  }
});

test("source metrics deduplicate chunks and expose attribution mismatches", () => {
  const data = fixture();
  const query = data.queries.find((row) => row.relevantSources.length > 0);
  const doc = data.documents.find((row) => row.source === query.relevantSources[0]);
  const hit = { source: doc.source, text: doc.content };
  const result = scoreQuery(query, [hit, hit, { source: doc.source, text: "fabricated excerpt" }], data.documents);
  assert.equal(result.reciprocalRank, 1);
  assert.equal(result.recallAt5, 1);
  assert.equal(result.duplicateSourceChunks, 2);
  assert.equal(result.attributionErrors.length, 1);
});

test("answerless false positives stay separate from positive ranking metrics", () => {
  const data = fixture();
  const negative = data.queries.find((row) => row.relevantSources.length === 0);
  const positive = data.queries.find((row) => row.relevantSources.length > 0);
  const doc = data.documents.find((row) => row.source === positive.relevantSources[0]);
  const rows = [
    scoreQuery(positive, [{ source: doc.source, text: doc.content }], data.documents),
    scoreQuery(negative, [{ source: doc.source, text: doc.content }], data.documents),
  ];
  const report = summarize(rows);
  assert.equal(report.positive.count, 1);
  assert.equal(report.positive.mrr, 1);
  assert.equal(report.answerless.count, 1);
  assert.equal(report.answerless.emptyResults, 0);
});
