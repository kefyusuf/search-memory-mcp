import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const hit = (r) => r.resultCount > 0;
const strict = (r) => hit(r) && r.durationMs < 5000;
const timedOut = (a) => a?.status === "error" && a.phaseTimings?.validationTimeouts > 0;
export function summarize(rows) {
  const count = (predicate) => rows.filter(predicate).length;
  const times = rows.map((r) => r.durationMs).sort((a, b) => a - b);
  const rank = (p) => times[Math.ceil(times.length * p) - 1];
  const attempts = rows.flatMap((r) => r.attempts);
  const ddg = attempts.filter((a) => a.provider === "duckduckgo" && timedOut(a));
  const sources = {};
  for (const a of attempts) if (a.status === "ok") sources[a.provider] = (sources[a.provider] ?? 0) + a.resultCount;
  return {
    n: rows.length,
    hits: count(hit),
    strict: count(strict),
    withoutPacing: count((r) => hit(r) && r.durationMsExcludingPacing < 5000),
    median: rank(0.5),
    p95: rank(0.95),
    max: times.at(-1),
    sources,
    ddgTimeouts: ddg.length,
    early: ddg.filter((a) => a.durationMs < 1500).length,
    consecutive: count((r) =>
      r.attempts.some(
        (a, i) =>
          a.provider === "duckduckgo" &&
          timedOut(a) &&
          r.attempts[i + 1]?.provider === "marginalia" &&
          timedOut(r.attempts[i + 1]),
      ),
    ),
    backoff: attempts.filter((a) => a.provider === "duckduckgo" && a.status === "backoff").length,
    challenges: attempts.filter((a) => a.provider === "duckduckgo" && a.error === "challenge").length,
  };
}
export function compare(before, after) {
  assert.equal(before.length, after.length);
  const changes = (test, was) => before.filter((r, i) => test(r) === was && test(after[i]) !== was).length;
  return {
    gained: changes(hit, false),
    lost: changes(hit, true),
    strictGained: changes(strict, false),
    strictLost: changes(strict, true),
  };
}
if (import.meta.main) {
  const read = (name) => readFileSync(new URL(name, import.meta.url));
  const corpus = createHash("sha256").update(read("wider-repeat-v1.jsonl")).digest("hex");
  const arms = { before: [], after: [] };
  const starts = [];
  let last = 0;
  for (const [i, arm] of ["before", "after", "after", "before", "before", "after"].entries()) {
    const report = JSON.parse(read("dns-window-" + i + ".json"));
    const { network, runs, attempts } = report;
    assert.equal(report.arm, arm);
    assert.equal(report.corpus, corpus);
    assert.equal(
      report.executor,
      arm === "before"
        ? "0ab033ddcd561c0f7ce2a8f2dc8083271b1ce8eb62237d1fe4e2c61ce7cf07ac"
        : "811ede66a921a36e7f0554c1ec0a91f351535ee622b2ac2986f7dd6f90f233c1",
    );
    assert.deepEqual(
      [report.mode, report.repeats, report.delayMs, report.concurrency, report.maxAttempts],
      ["fallback", 1, 1500, 1, 50],
    );
    assert(network.requests <= 50 && network.peakConcurrency === 1 && network.rejected === 0);
    const start = Date.parse(report.startedAt);
    assert(start - last >= 1500);
    if (i % 2 === 0 && i > 0) assert(start - starts[i - 2] >= 300000);
    starts.push(start);
    last = Date.parse(report.finishedAt);
    assert(last >= start);
    assert.equal(runs.length, 10);
    const rows = runs.map((r, j) => {
      assert.equal(r.queryId, "q" + String(j + 1).padStart(3, "0"));
      assert.equal(r.durationMs - r.pacingMs, r.durationMsExcludingPacing);
      const chain = attempts.filter((a) => a.queryId === r.queryId);
      assert(chain.length > 0);
      assert.equal(
        chain.reduce((n, a) => n + a.resultCount, 0),
        r.resultCount,
      );
      if (!strict(r) || chain.some(timedOut))
        console.log(
          i,
          r.queryId,
          r.durationMs,
          r.durationMsExcludingPacing,
          chain.map((a) => [a.provider, a.status, a.durationMs, a.phaseTimings?.validationTimeouts ?? 0]),
        );
      return { ...r, attempts: chain };
    });
    arms[arm].push(...rows);
    console.log(i, arm, report.startedAt, network.requests, JSON.stringify(summarize(rows)));
  }
  for (const [arm, rows] of Object.entries(arms)) console.log(arm, JSON.stringify(summarize(rows)));
  console.log(compare(arms.before, arms.after));
}
