import assert from "node:assert/strict";
import test from "node:test";
import { compare, metrics, panel } from "./mcp-window.mjs";
import {
  checkStart,
  inspect,
  observe,
  order,
  read,
  receipt,
  sequence,
  snapshot,
  summarize,
} from "./marginalia-recovery.mjs";

const start = Date.parse("2026-12-30T19:00:00Z");

test("retain the live empty, both pre-fix handoff runs and zero exposure to the new signals", () => {
  const captures = order.map((_, slot) => read(slot));
  const { sessions, exceptions } = summarize(captures);
  assert.deepEqual(
    sessions.map((r) => [r.strict, r.bingCalls, r.admissions, r.deferred]),
    [
      [15, 16, 21, 0],
      [16, 16, 19, 0],
      [16, 15, 31, 7],
      [16, 15, 30, 8],
    ],
  );
  assert.deepEqual(
    exceptions.map((r) => [r.slot, r.id, r.count]),
    [[0, "q015", 0]],
  );
  assert(sessions.every((r) => !r.lowYield && !r.recovery && !r.resumed && !r.rejected && !r.cacheHits));
  for (const { rows } of captures.slice(2)) {
    const after = rows.slice(8);
    assert(after.every((r) => r.source === "bing" && r.network.requests === 2));
    assert(after.every((r) => r.attempts[0].status === "empty" || r.attempts[0].requestedWaitMs === 1000));
  }
});

test("repeat the wait page before the pause and return a direct post-cooldown hit in the local fixture", async () => {
  const { guardedHttpFetch } = await import("./marginalia-recovery-fixture.mjs?pause=1");
  const url = (i) => `https://marginalia-search.com/search?query=${encodeURIComponent(panel[i - 1].query)}`;
  const response = await (await guardedHttpFetch(url(6))).text();
  assert.match(response, /Wait A Moment/);
  const href = response.match(/href="([^"]+)"/)[1];
  assert.match(await (await guardedHttpFetch(new URL(href, url(6)))).text(), /Wait A Moment/);
  assert.match(await (await guardedHttpFetch(url(9))).text(), /Independent fixture/);
});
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
  finishedAt: iso(slot >= 2 ? 215000 : 90000),
  rows: sequence(slot).map(({ id }, i) => ({
    id,
    startedAt: iso(i * 5500 + (slot >= 2 && i >= 8 ? 120000 : 0)),
    ms: 100,
    count: 5,
    source: "marginalia",
    trial: true,
    challenge: false,
    cache: "miss",
    decision: { lowYield: false, recovery: false, ...(slot >= 2 ? { cooldown: null } : {}) },
    attempts: [attempt("duckduckgo", "backoff"), attempt("marginalia", "ok")],
    network: { requests: 1, failures: 0, peakConcurrency: 1, rejected: 0 },
  })),
});

test("pin the corrected build and validate the same mid-session pause on both second-panel arms", () => {
  assert.notEqual(snapshot(2).build, snapshot(1).build);
  assert.equal(snapshot(3).build, snapshot(0).build);
  for (const slot of [2, 3]) {
    const session = report(slot);
    assert.equal(session.pauseMs, 125000);
    assert.equal(inspect(session).length, 16);
    session.rows[8].startedAt = iso(8 * 5500);
    assert.throws(() => inspect(session));
  }
});

test("classify only actual Marginalia cooldown events without exposing retry headers or error text", () => {
  const tracker = { recordRateLimit: () => 42, recordChallenge: () => true };
  const read = observe({ healthTracker: tracker }, "before", true);
  tracker.recordChallenge("duckduckgo");
  assert.equal(read([]).cooldown, null);
  assert.equal(tracker.recordRateLimit("marginalia", 30000), 42);
  assert.equal(read([attempt("marginalia", "error")]).cooldown, "retry-after");
  assert.equal(tracker.recordChallenge("marginalia"), true);
  assert.equal(read([attempt("marginalia", "error")]).cooldown, "challenge");
  assert.equal(read([]).cooldown, null);
  const bad = report(2);
  bad.rows[0].decision.cooldown = "raw response";
  assert.throws(() => inspect(bad));
  bad.rows[0].decision.cooldown = "challenge";
  assert.throws(() => inspect(bad));
});

test("report the two revisions separately and attribute a strict boundary miss to its exact session", () => {
  const sessions = order.map((_, i) => {
    const r = report(i);
    const shift = (time) => new Date(Date.parse(time) + i * 360000).toISOString();
    r.startedAt = shift(r.startedAt);
    r.finishedAt = shift(r.finishedAt);
    for (const row of r.rows) row.startedAt = shift(row.startedAt);
    return r;
  });
  sessions[2].rows.at(-1).ms = 5000;
  const result = summarize(sessions);
  assert.deepEqual(
    result.pairs.map((p) => p.strictLost),
    [0, 1],
  );
  assert.equal(result.sessions[2].commit, snapshot(2).commit);
  assert.equal(result.sessions[2].strict, 15);
  assert.deepEqual(
    result.exceptions.map((r) => r.slot),
    [2],
  );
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
