#!/usr/bin/env node
/**
 * Offline FTS-only baseline over KnowledgeIndex (no model loading/downloads).
 * Usage: node scripts/eval-retrieval.mjs [path/to/cases.jsonl] [--min-mrr 0.85] [--min-recall 0.85] [--min-precision1 0.8] [--min-cases 30]
 */
import { createReadStream, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

const { KnowledgeIndex } = await import(pathToFileURL(join(root, "build/knowledge/index-store.js")).href);
const { evaluateRetrieval, formatEvalReport } = await import(
  pathToFileURL(join(root, "build/eval/retrieval-eval.js")).href
);

const args = process.argv.slice(2);
const readFloatArg = (flag, fallback) => {
  const idx = args.indexOf(flag);
  if (idx < 0 || idx + 1 >= args.length) return fallback;
  const parsed = Number(args[idx + 1]);
  return Number.isFinite(parsed) ? parsed : fallback;
};

let positionalCasesPath = null;
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith("--")) {
    i++; // skip flag value
    continue;
  }
  positionalCasesPath = args[i];
  break;
}

const MIN_MRR = readFloatArg("--min-mrr", 0.85);
const MIN_RECALL_AT_5 = readFloatArg("--min-recall", 0.85);
const MIN_PRECISION_AT_1 = readFloatArg("--min-precision1", 0.8);
const MIN_CASES = readFloatArg("--min-cases", 30);

const casesPath = positionalCasesPath || join(root, "evals/retrieval/cases.jsonl");
if (!existsSync(casesPath)) {
  console.error(`Cases file not found: ${casesPath}`);
  process.exit(1);
}

const lines = createInterface({ input: createReadStream(casesPath, "utf8") });
const evalCases = [];

for await (const line of lines) {
  const trimmed = line.trim();
  if (!trimmed) continue;
  const row = JSON.parse(trimmed);
  const index = new KnowledgeIndex(":memory:", { enableEmbeddings: false });
  for (const doc of row.docs ?? []) {
    index.ingest({
      title: doc.title,
      source: doc.source,
      content: doc.content,
      category: "eval",
    });
  }

  const hits = await index.search(row.query, 5);
  evalCases.push({
    query: row.query,
    retrievedIds: hits.map((hit) => hit.source),
    relevantIds: row.relevant_sources ?? [],
  });
  await index.flush?.();
  index.close();
}

const report = evaluateRetrieval(evalCases, { ks: [1, 3, 5] });
console.log(formatEvalReport(report));

const gateFailures = [];
if (report.queryCount < MIN_CASES) {
  gateFailures.push(`queryCount ${report.queryCount} < floor ${MIN_CASES}`);
}
if (report.metrics.mrr < MIN_MRR) {
  gateFailures.push(`mrr ${report.metrics.mrr.toFixed(4)} < floor ${MIN_MRR.toFixed(4)}`);
}
if ((report.metrics.recallAt5 ?? 0) < MIN_RECALL_AT_5) {
  gateFailures.push(`recall@5 ${(report.metrics.recallAt5 ?? 0).toFixed(4)} < floor ${MIN_RECALL_AT_5.toFixed(4)}`);
}
if (report.metrics.precisionAt1 < MIN_PRECISION_AT_1) {
  gateFailures.push(`precision@1 ${report.metrics.precisionAt1.toFixed(4)} < floor ${MIN_PRECISION_AT_1.toFixed(4)}`);
}

if (gateFailures.length > 0) {
  console.error(`Retrieval eval gate FAILED: ${gateFailures.join("; ")}`);
  process.exitCode = 1;
}
