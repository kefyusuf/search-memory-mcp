import assert from "node:assert/strict";
import test from "node:test";
import { summarize, compare } from "./dns-window-analysis.mjs";

test("strict success needs a result and excludes the exact boundary", () => {
  const rows = [
    [1, 5000, 1500],
    [0, 100, 0],
    [1, 4999, 0],
  ].map(([resultCount, durationMs, pacingMs]) => ({
    resultCount,
    durationMs,
    pacingMs,
    durationMsExcludingPacing: durationMs - pacingMs,
    attempts: [],
  }));
  assert.deepEqual([summarize(rows).hits, summarize(rows).strict, summarize(rows).withoutPacing], [2, 1, 2]);
  assert.equal(summarize(rows).p95, 5000);
  assert.deepEqual(compare(rows, [rows[1], rows[2], rows[0]]), { gained: 1, lost: 1, strictGained: 1, strictLost: 1 });
});
test("separate early validation failures from ordinary errors and slow failures", () => {
  const ddg = { provider: "duckduckgo", status: "error", durationMs: 1000, phaseTimings: { validationTimeouts: 1 } };
  const rows = [
    [ddg, { provider: "bing" }],
    [
      { ...ddg, durationMs: 1500 },
      { ...ddg, provider: "marginalia" },
    ],
    [{ ...ddg, phaseTimings: {} }],
  ].map((attempts) => ({ resultCount: 0, durationMs: 3000, attempts }));
  const result = summarize(rows);
  assert.deepEqual([result.ddgTimeouts, result.early, result.consecutive], [2, 1, 1]);
});
