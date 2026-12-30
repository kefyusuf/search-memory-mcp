import assert from "node:assert/strict";
import test from "node:test";
import { compare, metrics, panel } from "./mcp-window.mjs";
import { checkStart, inspect, observe, order, receipt, sequence, snapshot } from "./marginalia-recovery.mjs";

const start = Date.parse("2026-12-30T19:00:00Z");
const iso = (ms) => new Date(start + ms).toISOString();
const attempt = (provider, status) => ({
  provider,
  status,
  resultCount: status === "ok" ? 5 : 0,
  durationMs: 10,
  ...(status === "backoff" ? {} : { phaseTimings: { transportAttempts: 1 } }),
});
const report = (slot) => ({
  ...snapshot(slot),
  startedAt: iso(0),
  finishedAt: iso(90000),
  rows: sequence(slot).map(({ id }, i) => ({
    id,
    startedAt: iso(i * 5500),
    ms: 100,
    count: 5,
    source: "marginalia",
    trial: true,
    challenge: false,
    cache: "miss",
    decision: { lowYield: false, recovery: false },
    attempts: [attempt("duckduckgo", "backoff"), attempt("marginalia", "ok")],
    network: { requests: 1, failures: 0, peakConcurrency: 1, rejected: 0 },
  })),
});

test("observe original signals without extra decisions and reset after each request", () => {
  const calls = [];
  const peer = {
    name: "marginalia",
    shouldYieldTrial(key) {
      calls.push(key);
      return key === "empty";
    },
  };
  const tracker = {
    isTrialRecoveryDue(name) {
      calls.push(name);
      return name === "marginalia";
    },
  };
  const finish = observe({ providers: [peer], healthTracker: tracker }, "after");
  assert.equal(peer.shouldYieldTrial("empty"), true);
  assert.deepEqual(finish([attempt("bing", "ok")]), { lowYield: true, recovery: false });
  assert.equal(tracker.isTrialRecoveryDue("marginalia"), true);
  assert.deepEqual(finish([attempt("duckduckgo", "backoff"), attempt("marginalia", "ok")]), {
    lowYield: false,
    recovery: true,
  });
  assert.deepEqual(finish([]), { lowYield: false, recovery: false });
  assert.deepEqual(calls, ["empty", "marginalia"]);
});

test("two matched panels retain both trial-capable builds and isolate historical receipts", () => {
  assert.deepEqual(order, ["before", "after", "after", "before"]);
  assert.deepEqual(
    sequence(0)
      .slice(0, 6)
      .map((q) => q.id),
    ["q001", "q002", "q003", "q006", "q005", "q008"],
  );
  assert.deepEqual(sequence(2), panel);
  for (const slot of [0, 2]) {
    assert.deepEqual(sequence(slot), sequence(slot + 1));
    assert.deepEqual(new Set(sequence(slot)), new Set(panel));
    assert.match(receipt(slot).pathname, /marginalia-recovery-\d\.jsonl$/);
    const before = inspect(report(slot)),
      after = inspect(report(slot + 1));
    assert.equal(metrics(before).trials, 16);
    assert.equal(compare(before, after).lost, 0);
  }
  assert.throws(() => snapshot(4));
  assert.throws(() => checkStart([{ slot: 0, finishedAt: iso(0) }], 1, start + 119999));
  checkStart([{ slot: 0, finishedAt: iso(0) }], 1, start + 120000);
});

test("reject unpinned builds, changed order, inconsistent recovery and unredacted decisions", () => {
  for (const change of [
    (r) => {
      r.commit = snapshot(0).commit;
    },
    (r) => {
      r.rows.reverse();
    },
    (r) => {
      r.rows[0].decision.raw = "sensitive";
    },
    (r) => {
      r.rows[0].decision.lowYield = true;
    },
    (r) => {
      r.rows[0].decision.recovery = "yes";
    },
    (r) => {
      r.rows[0].decision.recovery = true;
      r.rows[0].attempts = [attempt("bing", "ok")];
      r.rows[0].source = "bing";
      r.rows[0].trial = false;
    },
  ]) {
    const r = report(1);
    change(r);
    assert.throws(() => inspect(r));
  }
  const control = report(0);
  control.rows[0].decision.recovery = true;
  assert.throws(() => inspect(control));
  const candidate = report(1);
  candidate.rows[0].decision.recovery = true;
  assert.equal(inspect(candidate)[0].decision.recovery, true);
});
