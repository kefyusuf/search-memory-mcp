import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { observeBudget } from "./observe-budget.mjs";
import { buildProviders } from "../../build/providers/registry.js";
import { withProviderRequestBudget } from "../../build/providers/request-budget.js";
import { runProviderBaseline } from "../../build/eval/provider-benchmark.js";
import { closeGuardedHttpAgents } from "../../build/security/guarded-fetch.js";
import { validateLiveBudget } from "../../scripts/provider-benchmark-controls.mjs";

const [, , live, id] = process.argv;
assert(live === "--live" && ["1", "2", "3"].includes(id));
const file = (n) => "evals/providers/adaptive-budget-v1-w" + n + ".json";
assert(!existsSync(file(id)));
if (Number(id) > 1) {
  const previous = JSON.parse(readFileSync(file(Number(id) - 1), "utf8"));
  assert(Date.now() - Date.parse(previous.startedAt) >= 300000);
}
const hashes = JSON.parse(readFileSync("evals/providers/adaptive-budget-v1-frozen.json", "utf8"));
for (const [path, hash] of Object.entries(hashes))
  assert.equal(createHash("sha256").update(readFileSync(path)).digest("hex"), hash, path);
const names = ["duckduckgo", "marginalia", "bing"];
const budget = validateLiveBudget({
  live: true,
  maxRequests: 100,
  concurrency: 1,
  delayMs: 1500,
  providers: names,
  env: process.env,
});
assert.equal(budget.paid, false);
const corpus = "evals/providers/wider-repeat-v1.jsonl";
const queries = readFileSync(corpus, "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
assert.equal(queries.length, 10);
const observations = [];
const providers = buildProviders(names).map((p) => observeBudget(p, observations));
assert.deepEqual(
  providers.map((p) => p.name),
  names,
);
console.error = () => {
  // Suppress provider diagnostics that may contain query text.
};
try {
  const measured = await withProviderRequestBudget(100, () =>
    runProviderBaseline({ providers, queries, mode: "fallback", repeats: 3, maxAttempts: 100, delayMs: 1500 }),
  );
  const report = {
    ...measured.result,
    observations,
    network: measured.network,
    cost: { observedRequestCostUpperBound: budget.paidUpperBoundUsd },
    corpus: { sha256: hashes[corpus] },
    node: process.version,
  };
  writeFileSync(file(id), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  console.log(
    report.startedAt,
    report.finishedAt,
    report.network,
    report.runs.filter((r) => r.resultCount > 0 && r.durationMs < 5000).length,
    observations.filter((o) => o.timeout),
  );
} finally {
  await closeGuardedHttpAgents();
}
