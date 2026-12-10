#!/usr/bin/env node
/**
 * P1-03 offline quality harness: scores the labeled local-retrieval subset
 * of evals/quality/queries.jsonl against the shared fixture corpus
 * (evals/quality/local-corpus.jsonl) on one FTS-only in-memory
 * KnowledgeIndex - deterministic, no models, no network. The web subset is
 * structural only and is counted but not scored offline.
 * Usage: node scripts/eval-quality.mjs [--json PATH]
 */
import { createInterface } from "node:readline";
import { createReadStream } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

const { KnowledgeIndex } = await import(pathToFileURL(join(root, "build/knowledge/index-store.js")).href);
const { evaluateRetrieval, ndcgAtK } = await import(pathToFileURL(join(root, "build/eval/retrieval-eval.js")).href);

const jsonArg = process.argv.indexOf("--json");
const jsonPath = jsonArg >= 0 ? process.argv[jsonArg + 1] : null;
const readFloatArg = (flag, fallback) => {
  const idx = process.argv.indexOf(flag);
  if (idx < 0 || idx + 1 >= process.argv.length) return fallback;
  const parsed = Number(process.argv[idx + 1]);
  return Number.isFinite(parsed) ? parsed : fallback;
};
const MIN_NDCG_AT_5 = readFloatArg("--min-ndcg", 0.9);
const MIN_MRR = readFloatArg("--min-mrr", 0.9);
const MIN_RECALL_AT_5 = readFloatArg("--min-recall", 0.9);
const MIN_TOP1_ACCURACY = readFloatArg("--min-top1", 0.9);

async function readJsonl(path) {
  const rows = [];
  const lines = createInterface({ input: createReadStream(path, "utf8") });
  for await (const line of lines) {
    const trimmed = line.trim();
    if (trimmed) rows.push(JSON.parse(trimmed));
  }
  return rows;
}

const corpus = await readJsonl(join(root, "evals/quality/local-corpus.jsonl"));
const queries = await readJsonl(join(root, "evals/quality/queries.jsonl"));

const index = new KnowledgeIndex(":memory:", { enableEmbeddings: false });
for (const doc of corpus) {
  index.ingest({
    title: doc.title,
    source: `evals-quality://${doc.id}`,
    content: doc.content,
    category: "quality-eval",
  });
}
await index.flush();

const localQueries = queries.filter((q) => q.kind === "local");
const webQueries = queries.filter((q) => q.kind === "web");

const positiveCases = [];
const negativeFailures = [];
let negativesPassed = 0;
let top1Hits = 0;
let top1Total = 0;
const perQuery = [];

for (const q of localQueries) {
  const hits = await index.search(q.query, 5);
  const retrievedIds = [...new Set(hits.map((hit) => hit.source))];
  if (q.expectEmpty) {
    if (hits.length === 0) negativesPassed++;
    else negativeFailures.push({ id: q.id, query: q.query, firstHit: hits[0]?.source });
    continue;
  }
  const relevantIds = (q.relevantDocIds ?? []).map((id) => `evals-quality://${id}`);
  const ndcg = ndcgAtK(retrievedIds, relevantIds, 5);
  positiveCases.push({ query: q.query, retrievedIds, relevantIds });
  if (q.top1DocId) {
    top1Total++;
    if (retrievedIds[0] === `evals-quality://${q.top1DocId}`) top1Hits++;
  }
  perQuery.push({
    id: q.id,
    locale: q.locale,
    split: q.split,
    ndcgAt5: ndcg,
    top1Hit: q.top1DocId ? retrievedIds[0] === `evals-quality://${q.top1DocId}` : null,
  });
}

const report = evaluateRetrieval(positiveCases, { ks: [1, 3, 5] });
// Reuse the per-query nDCG@5 already computed in the loop above.
const ndcgAt5 = perQuery.reduce((sum, entry) => sum + entry.ndcgAt5, 0) / Math.max(positiveCases.length, 1);
const byLocale = {};
const splitBuckets = {};
for (let i = 0; i < positiveCases.length; i++) {
  const entry = perQuery[i];
  const locale = entry.locale;
  byLocale[locale] ??= { count: 0, ndcgSum: 0 };
  byLocale[locale].count++;
  byLocale[locale].ndcgSum += entry.ndcgAt5;

  const split = entry.split ?? "unspecified";
  splitBuckets[split] ??= { cases: [], ndcgSum: 0, top1Hits: 0, top1Total: 0 };
  splitBuckets[split].cases.push(positiveCases[i]);
  splitBuckets[split].ndcgSum += entry.ndcgAt5;
  if (entry.top1Hit !== null) {
    splitBuckets[split].top1Total++;
    if (entry.top1Hit) splitBuckets[split].top1Hits++;
  }
}
for (const locale of Object.keys(byLocale)) {
  byLocale[locale].ndcgAt5 = byLocale[locale].ndcgSum / byLocale[locale].count;
  delete byLocale[locale].ndcgSum;
}
const bySplit = {};
for (const [split, bucket] of Object.entries(splitBuckets)) {
  const splitReport = evaluateRetrieval(bucket.cases, { ks: [1, 3, 5] });
  bySplit[split] = {
    count: bucket.cases.length,
    ndcgAt5: bucket.ndcgSum / Math.max(bucket.cases.length, 1),
    mrr: splitReport.metrics.mrr,
    recallAt5: splitReport.metrics.recallAt5 ?? 0,
    precisionAt1: splitReport.metrics.precisionAt1,
    precisionAt5: splitReport.metrics.precisionAt5 ?? 0,
    top1Accuracy: bucket.top1Total > 0 ? bucket.top1Hits / bucket.top1Total : null,
  };
}
const top1Accuracy = top1Total > 0 ? top1Hits / top1Total : null;

const summary = {
  set: "P1-03 offline quality set",
  totals: {
    queries: queries.length,
    local: localQueries.length,
    webStructuralSkipped: webQueries.length,
    positive: positiveCases.length,
    negatives: localQueries.length - positiveCases.length,
  },
  metrics: {
    ...report.metrics,
    ndcgAt5,
    top1Accuracy,
  },
  byLocale,
  bySplit,
  negatives: { passed: negativesPassed, failed: negativeFailures.length, failures: negativeFailures },
  perQuery: perQuery.map(({ id, locale, split, ndcgAt5: score }) => ({ id, locale, split, ndcgAt5: score })),
};

const formatKey = (key) => key.replace(/^recallAt(\d+)$/, "recall@$1").replace(/^precisionAt(\d+)$/, "precision@$1");
const metricLines = Object.entries(summary.metrics)
  .filter(([, value]) => typeof value === "number")
  .map(([key, value]) => `  ${formatKey(key)}: ${value.toFixed(4)}`)
  .join("\n");
console.log(
  `P1-03 offline quality report\nqueries: ${queries.length} (local ${localQueries.length}: ${positiveCases.length} labeled + ${localQueries.length - positiveCases.length} negatives; web-structural skipped: ${webQueries.length})\n\nmetrics:\n${metricLines}`,
);
for (const [locale, stats] of Object.entries(byLocale)) {
  console.log(`  ${locale}: nDCG@5 ${stats.ndcgAt5.toFixed(4)} over ${stats.count} queries`);
}
for (const [split, stats] of Object.entries(bySplit)) {
  console.log(
    `  split=${split}: nDCG@5 ${stats.ndcgAt5.toFixed(4)}, MRR ${stats.mrr.toFixed(4)}, recall@5 ${stats.recallAt5.toFixed(4)} over ${stats.count} queries`,
  );
}
console.log(`  top1Accuracy: ${top1Accuracy === null ? "n/a" : top1Accuracy.toFixed(4)} (${top1Hits}/${top1Total})`);
console.log(
  `  negatives (expectEmpty): ${negativesPassed}/${negativesPassed + negativeFailures.length} returned zero hits`,
);
const gateFailures = [];
if (negativeFailures.length > 0) {
  for (const failure of negativeFailures) console.error(`  NEGATIVE FAIL ${failure.id}: first hit ${failure.firstHit}`);
  gateFailures.push(`${negativeFailures.length} negative query failure(s)`);
}
if (ndcgAt5 < MIN_NDCG_AT_5) {
  gateFailures.push(`ndcgAt5 ${ndcgAt5.toFixed(4)} < floor ${MIN_NDCG_AT_5.toFixed(4)}`);
}
if (report.metrics.mrr < MIN_MRR) {
  gateFailures.push(`mrr ${report.metrics.mrr.toFixed(4)} < floor ${MIN_MRR.toFixed(4)}`);
}
if ((report.metrics.recallAt5 ?? 0) < MIN_RECALL_AT_5) {
  gateFailures.push(`recall@5 ${(report.metrics.recallAt5 ?? 0).toFixed(4)} < floor ${MIN_RECALL_AT_5.toFixed(4)}`);
}
if (top1Accuracy !== null && top1Accuracy < MIN_TOP1_ACCURACY) {
  gateFailures.push(`top1Accuracy ${top1Accuracy.toFixed(4)} < floor ${MIN_TOP1_ACCURACY.toFixed(4)}`);
}

if (jsonPath) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(jsonPath, JSON.stringify(summary, null, 2));
  console.log(`report written: ${jsonPath}`);
}
index.close();

if (gateFailures.length > 0) {
  console.error(`P1-03 quality gate FAILED: ${gateFailures.join("; ")}`);
  process.exitCode = 1;
}
