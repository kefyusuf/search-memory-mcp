import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const root = new URL("../../", import.meta.url);
const prefix = "evals/providers/exhaustion-v1";
const read = (f) => JSON.parse(readFileSync(new URL(f, root), "utf8"));
const raw = read(`${prefix}.json`),
  report = read(`${prefix}-summary.json`);
const stats = (rows) => {
  const sorted = rows.map((r) => r.durationMs).sort((a, b) => a - b);
  const pct = (q) => (sorted.length ? sorted[Math.ceil(q * sorted.length) - 1] : null);
  const good = rows.filter((r) => r.resultCount > 0 && r.durationMs < 5000).length;
  return {
    total: rows.length,
    resultful: rows.filter((r) => r.resultCount > 0).length,
    resultfulUnder5s: good,
    rate: rows.length ? good / rows.length : null,
    p50Ms: pct(0.5),
    p95Ms: pct(0.95),
    maxMs: pct(1),
  };
};
function check(rows, block) {
  for (const [key, value] of Object.entries(stats(rows))) assert.equal(block[key], value, key);
}
assert.equal(raw.evidenceVersion, 3);
assert.equal(raw.mode, "fallback");
assert.equal(raw.concurrency, 1);
assert.equal(raw.delayMs, 1500);
assert.equal(raw.repeats, 3);
assert.equal(raw.runs.length, 30);
assert(raw.network.requests <= 100);
assert.equal(raw.network.peakConcurrency, 1);
assert.equal(raw.cost.reservedUpperBound, 0);
assert.deepEqual(report.network, raw.network);
check(raw.runs, report.current.overall);
const wins = {},
  items = {};
for (const [index, run] of raw.runs.entries()) {
  assert.equal(run.queryId, `q${String((index % 10) + 1).padStart(3, "0")}`);
  assert.equal(run.repetition, Math.floor(index / 10) + 1);
  assert.equal(run.locale.language, index % 2 === 0 ? "en" : "tr");
  assert.equal(run.durationMs, run.pacingMs + run.durationMsExcludingPacing);
  const path = raw.attempts.filter((a) => a.queryId === run.queryId && a.repetition === run.repetition);
  const winners = path.filter((a) => a.status === "ok");
  assert.equal(winners.length, run.resultCount ? 1 : 0);
  const source = winners[0]?.provider ?? "none";
  wins[source] = (wins[source] ?? 0) + 1;
  if (run.resultCount) items[source] = (items[source] ?? 0) + run.resultCount;
  const exported = report.runLedger[index];
  assert.equal(exported.source, source);
  assert.equal(exported.durationMs, run.durationMs);
  assert.equal(exported.handoffCount, path.filter((a) => a.status === "deferred").length);
}
assert.deepEqual(report.current.sources.winningCalls, wins);
assert.deepEqual(report.current.sources.returnedItems, items);
for (const q of report.current.byQuery)
  check(
    raw.runs.filter((r) => r.queryId === q.queryId),
    q,
  );
for (const r of report.current.byRepetition)
  check(
    raw.runs.filter((x) => x.repetition === r.repetition),
    r,
  );
check(
  raw.runs.filter((r) => r.repetition === 1),
  report.current.firstRepetition,
);
check(
  raw.runs.filter((r) => r.repetition > 1),
  report.current.laterRepetitions,
);
check(
  raw.runs.filter((r) => r.queryId === "q002"),
  report.current.q002.overall,
);
assert.equal(report.current.activation.deferredRecords, raw.attempts.filter((a) => a.status === "deferred").length);
assert.equal(report.current.activation.resumedRecords, raw.attempts.filter((a) => a.resumed).length);
for (const [name, p] of Object.entries(report.current.providers)) {
  const a = raw.attempts.filter((a) => a.provider === name);
  assert.equal(p.records, a.length);
  for (const status of ["ok", "empty", "error", "backoff", "deferred"])
    assert.equal(p[status], a.filter((x) => x.status === status).length);
  assert.equal(
    p.transportAttempts,
    a.reduce((n, x) => n + (x.phaseTimings?.transportAttempts ?? 0), 0),
  );
}
assert.equal(
  report.current.adverseObservations.length,
  raw.runs.filter((r) => !r.resultCount || r.durationMs >= 5000).length,
);
const historical = [1, 2, 3].flatMap((i) => read(`evals/providers/validation-windows-v1-w${i}.json`).runs);
check(read("evals/providers/long-wait-v1.json").runs, report.historicalComparisons[0].overall);
check(historical, report.historicalComparisons[1].overall);
for (const name of ["bing", "marginalia"]) {
  const phases = raw.attempts
    .filter((a) => a.provider === name && a.phaseTimings?.transportAttempts)
    .map((a) => ({
      queryId: a.queryId,
      repetition: a.repetition,
      status: a.status,
      durationMs: a.durationMs,
      phaseTimings: a.phaseTimings,
      resumed: Boolean(a.resumed),
    }));
  assert.deepEqual(report.phaseObservations[name], phases);
}
for (const [file, hash] of Object.entries(read(`${prefix}-provenance.json`).hashes))
  assert.equal(
    createHash("sha256")
      .update(readFileSync(new URL(file, root)))
      .digest("hex"),
    hash,
    file,
  );
console.log(
  "Independent run/query/repetition/source/activation/provider/phase denominator, historical and provenance checks passed.",
);

const retryRows = raw.attempts.filter((a) => a.provider === "bing" && a.phaseTimings?.emptyRetries > 0);
assert.equal(
  report.retrySummary.starts,
  retryRows.reduce((n, a) => n + a.phaseTimings.emptyRetries, 0),
);
assert.equal(report.retrySummary.records, retryRows.length);
for (const status of ["ok", "empty", "error"])
  assert.equal(
    report.retrySummary[status === "ok" ? "resultful" : status],
    retryRows.filter((a) => a.status === status).length,
  );
assert.deepEqual(
  report.retrySummary.observations,
  retryRows.map((a) => ({ window: 1, ...a })),
);
console.log("Independent clean-empty retry exposure/outcome accounting passed.");
