import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { validateLiveBudget } from "../../scripts/provider-benchmark-controls.mjs";
const [, , live, slot] = process.argv;
const i = Number(slot);
assert(live === "--live" && Number.isInteger(i) && i >= 0 && i < 6);
const arm = ["before", "after", "after", "before", "before", "after"][i];
const root = ".cache/341/" + arm + "/";
const file = (n) => "evals/providers/dns-window-" + n + ".json";
assert(!existsSync(file(i)));
if (i > 0) {
  const previous = JSON.parse(readFileSync(file(i - 1), "utf8"));
  assert(Date.now() - Date.parse(previous.finishedAt) >= 1500);
  if (i % 2 === 0) assert(Date.now() - Date.parse(JSON.parse(readFileSync(file(i - 2), "utf8")).startedAt) >= 300000);
}
const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const executor = sha(root + "search/executor.js");
assert.equal(
  executor,
  arm === "before"
    ? "0ab033ddcd561c0f7ce2a8f2dc8083271b1ce8eb62237d1fe4e2c61ce7cf07ac"
    : "811ede66a921a36e7f0554c1ec0a91f351535ee622b2ac2986f7dd6f90f233c1",
);
const corpus = "evals/providers/wider-repeat-v1.jsonl";
assert.equal(sha(corpus), "68cba780ef8de2d3e418986f0cdaef83b83a4e00ec1fd357e7f75b323e0c5c25");
const queries = readFileSync(corpus, "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
const names = ["duckduckgo", "marginalia", "bing"];
const budget = validateLiveBudget({
  live: true,
  maxRequests: 50,
  concurrency: 1,
  delayMs: 1500,
  providers: names,
  env: process.env,
});
assert.equal(budget.paid, false);
const load = (path) => import("../../" + root + path + ".js");
const { buildProviders } = await load("providers/registry");
const { withProviderRequestBudget } = await load("providers/request-budget");
const { runProviderBaseline } = await load("eval/provider-benchmark");
const { closeGuardedHttpAgents } = await load("security/guarded-fetch");
console.error = () => undefined;
try {
  const { result, network } = await withProviderRequestBudget(50, () =>
    runProviderBaseline({
      providers: buildProviders(names),
      queries,
      mode: "fallback",
      repeats: 1,
      maxAttempts: 50,
      delayMs: 1500,
    }),
  );
  const report = { arm, executor, corpus: sha(corpus), node: process.version, network, ...result };
  writeFileSync(file(i), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  console.log(i, arm, result.startedAt, result.finishedAt, network, result.sli.resultfulRuns);
} finally {
  await closeGuardedHttpAgents();
}
