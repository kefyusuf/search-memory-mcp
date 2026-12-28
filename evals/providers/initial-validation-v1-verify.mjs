import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const read = (name) => JSON.parse(readFileSync(resolve(here, name), "utf8"));
const summary = read("initial-validation-v1-summary.json");
const provenance = read("initial-validation-v1-provenance.json");
for (const [file, digest] of Object.entries(provenance.evidenceHashes)) {
  assert.equal(
    createHash("sha256")
      .update(readFileSync(resolve(here, file)))
      .digest("hex"),
    digest,
    file,
  );
}
for (const [file, digest] of Object.entries(provenance.frozenIdentities)) {
  assert.equal(
    createHash("sha256")
      .update(readFileSync(resolve(root, file)))
      .digest("hex"),
    digest,
    file,
  );
}
function metrics(rows) {
  const sorted = rows.map((r) => r.durationMs).sort((a, b) => a - b);
  return {
    total: rows.length,
    resultful: rows.filter((r) => r.resultCount > 0).length,
    resultfulUnder5s: rows.filter((r) => r.resultCount > 0 && r.durationMs < 5000).length,
    p50Ms: sorted[Math.ceil(rows.length / 2) - 1],
    p95Ms: sorted[Math.ceil(rows.length * 0.95) - 1],
    maxMs: sorted.at(-1),
  };
}
const count = (values) => values.reduce((out, key) => ({ ...out, [key]: (out[key] ?? 0) + 1 }), {});
for (const [label, file] of [
  ["current", "initial-validation-v1-live.json"],
  ...[1, 2, 3].map((n) => [`retryWindow${n}`, `retry-windows-v1-w${n}.json`]),
]) {
  const raw = read(file);
  const actual = label === "current" ? summary.current : summary.historical[label];
  assert.equal(raw.mode, "fallback");
  assert.equal(raw.concurrency, 1);
  assert.equal(raw.delayMs, 1500);
  assert.equal(raw.repeats, 3);
  assert.equal(raw.runs.length, 30);
  assert.equal(new Set(raw.runs.map((r) => `${r.queryId}/${r.repetition}`)).size, 30);
  assert(raw.network.requests <= 100);
  assert.equal(raw.network.rejected, 0);
  assert.equal(raw.cost.observedRequestCostUpperBound, 0);
  const ledger = raw.runs.map((r) => {
    const attempts = raw.attempts.filter((a) => a.queryId === r.queryId && a.repetition === r.repetition);
    const selected = attempts.filter((a) => a.status === "ok" && a.resultCount > 0).at(-1)?.provider ?? "none";
    assert.equal(r.resultCount > 0, selected !== "none");
    return { ...r, source: selected, attempts };
  });
  assert.deepEqual(actual, {
    startedAt: raw.startedAt,
    finishedAt: raw.finishedAt,
    overall: metrics(raw.runs),
    first: metrics(raw.runs.filter((r) => r.repetition === 1)),
    later: metrics(raw.runs.filter((r) => r.repetition > 1)),
    q002: metrics(raw.runs.filter((r) => r.queryId === "q002")),
    sources: count(ledger.map((r) => r.source)),
    providerStatuses: Object.fromEntries(
      ["duckduckgo", "marginalia", "bing"].map((p) => [
        p,
        count(raw.attempts.filter((a) => a.provider === p).map((a) => a.status)),
      ]),
    ),
    retryStarts: raw.attempts.reduce((n, a) => n + (a.phaseTimings?.emptyRetries ?? 0), 0),
    network: raw.network,
    ledger,
  });
  if (label === "current") {
    for (const [file, digest] of Object.entries(raw.implementation))
      assert.equal(provenance.frozenIdentities[file], digest);
    assert.equal(raw.corpus.sha256, provenance.frozenIdentities["evals/providers/wider-repeat-v1.jsonl"]);
  }
}
assert.equal(
  metrics([
    { durationMs: 4999, resultCount: 1 },
    { durationMs: 5000, resultCount: 1 },
    { durationMs: 1, resultCount: 0 },
  ]).resultfulUnder5s,
  1,
);
console.log(
  `Verified all current/historical reductions and ${Object.keys(provenance.frozenIdentities).length} frozen SHA-256 identities.`,
);
