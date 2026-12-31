import assert from "node:assert/strict";
import test from "node:test";
import {
  checkStart,
  inspect,
  observe,
  order,
  receipt,
  sequence,
  snapshot,
  summarize,
  verify,
} from "./marginalia-pacing.mjs";
import { inspectRows, panel } from "./mcp-window.mjs";

const epoch = Date.parse("2026-12-31T06:00:00Z");
const iso = (ms) => new Date(epoch + ms).toISOString();
const attempt = (provider, status = "ok") => ({
  provider,
  status,
  resultCount: status === "ok" ? 5 : 0,
  durationMs: 10,
  ...(status === "backoff" ? {} : { phaseTimings: { transportAttempts: 1 } }),
  ...(status === "deferred" ? { requestedWaitMs: 1000 } : {}),
});
const row = (id, ms, source = "bing") => ({
  id,
  startedAt: iso(ms),
  ms: 100,
  count: 5,
  source,
  trial: false,
  challenge: false,
  cache: "miss",
  attempts: [attempt(source)],
  network: { requests: 1, rejected: 0, failures: 0, peakConcurrency: 1 },
});

test("accept a verified paced trial without fabricating a DDG backoff or relaxing previous receipts", () => {
  const sample = {
    slot: 1,
    rows: [{ ...row("q001", 100, "marginalia"), trial: true }],
    startedAt: iso(0),
    finishedAt: iso(300),
  };
  const panel1 = panel.slice(0, 1);
  assert.throws(() => inspectRows(sample, panel1, true));
  assert.equal(inspectRows(sample, panel1, true, (i) => i === 0)[0].trial, true);
  sample.rows[0] = { ...row("q001", 100), trial: true };
  assert.throws(() => inspectRows(sample, panel1, true, () => true));
});

const decision = () => ({ lowYield: false, recovery: false, cooldown: null, armed: false, paced: false });
const session = (slot) => {
  const offset = Math.floor(slot / 2) * 21600000 + (slot % 2) * 600000;
  return {
    ...snapshot(slot),
    startedAt: iso(offset),
    finishedAt: iso(offset + 310000),
    rows: panel.map(({ id }, i) => ({
      ...row(id, offset + 1000 + i * 11000 + (i >= 8 ? 120000 : 0)),
      decision: decision(),
    })),
  };
};

function handoff(r) {
  r.attempts.unshift(attempt("marginalia", "deferred"));
  r.network.requests++;
}

test("pin the parent and merged builds, same query order, post-q008 pause and balanced four pairs", () => {
  assert.deepEqual(order, ["before", "after", "after", "before", "after", "before", "before", "after"]);
  assert.equal(snapshot(0).commit, "83f33148194a18da8852921435ad3ae182b6ea92");
  assert.equal(snapshot(1).commit, "7d9aea2dc6f8e4c7af4d1e8a07d96db5429fd940");
  assert.notEqual(snapshot(0).build, snapshot(1).build);
  for (let slot = 0; slot < 8; slot++) {
    assert.deepEqual(sequence(slot), panel);
    assert.equal(snapshot(slot).pauseMs, 125000);
    assert.equal(snapshot(slot).delayMs, 5200);
    assert.equal(snapshot(slot).perProcess, 35);
    assert(receipt(slot).href.endsWith(`/marginalia-pacing-${slot}.jsonl`));
    assert.equal(inspect(session(slot)).length, 16);
  }
  assert.throws(() => snapshot(8));
  const r = session(1);
  r.rows[8].startedAt = iso(Date.parse(r.rows[7].startedAt) - epoch + 124000);
  assert.throws(() => inspect(r), /pause/);
  const altered = session(1);
  altered.build = snapshot(0).build;
  assert.throws(() => inspect(altered));
});

test("enforce spacing, strict slot order and budgets for every receipt including interrupted sessions", () => {
  const a = session(0),
    b = session(1);
  assert.throws(() => checkStart([a], 1, Date.parse(a.finishedAt) + 119999));
  assert.throws(() => checkStart([a, b], 2, epoch + 14400000 - 1));
  assert.throws(() => verify([b, a]));
  assert.throws(() => summarize([a, b]));
  assert.throws(() => verify([a, { ...b, rows: b.rows.slice(1) }]));
  assert.throws(() => inspect({ ...a, raw: "invalid" }));
  a.rows[0].decision.extra = true;
  assert.throws(() => inspect(a));
  delete a.rows[0].decision.extra;
  a.rows[0].attempts[0].phaseTimings.transportAttempts = a.rows[0].network.requests = 7;
  assert.throws(() => inspect(a));
  for (const r of a.rows) r.attempts[0].phaseTimings.transportAttempts = r.network.requests = 3;
  assert.throws(() => inspect(a));
});

test("observe the activation separately from a routing decision, reset per call and preserve original arguments", () => {
  let active = false,
    lookups = 0;
  const tracker = {
    recordRateLimit: () => 7,
    recordChallenge: () => 8,
    isTrialRecoveryDue: (name) => name === "marginalia",
    isPacingWaits(name) {
      lookups++;
      assert.equal(this, tracker);
      return name === "duckduckgo" && active;
    },
  };
  const peer = { name: "marginalia", shouldYieldTrial: (locale) => locale === "tr" };
  const read = observe({ providers: [peer], healthTracker: tracker }, "after");
  const m = attempt("marginalia", "deferred");
  assert.equal(tracker.isPacingWaits("duckduckgo"), false);
  active = true;
  assert.deepEqual(read([m, attempt("bing")]), { ...decision(), armed: true });
  assert.equal(lookups, 2);
  assert.equal(tracker.isPacingWaits("duckduckgo"), true);
  assert(peer.shouldYieldTrial("tr"));
  assert.deepEqual(read([attempt("bing")]), { ...decision(), paced: true, lowYield: true });
  assert.deepEqual(read([]), decision());
  delete tracker.isPacingWaits;
  const before = observe({ providers: [peer], healthTracker: tracker }, "before");
  assert(tracker.isTrialRecoveryDue("marginalia"));
  assert.equal(tracker.recordRateLimit("marginalia", 123), 7);
  assert.deepEqual(before([attempt("marginalia", "error")]), {
    ...decision(),
    recovery: true,
    cooldown: "retry-after",
  });
});

test("distinguish the second handoff, active rows, admitted post-cooldown trials and earlier cooldown trials", () => {
  const set = order.map((_, slot) => session(slot));
  const after = set[1].rows;
  after[2].trial = true;
  after[2].attempts.unshift(attempt("duckduckgo", "backoff"), attempt("marginalia", "empty"));
  after[2].network.requests = 2;
  handoff(after[8]);
  handoff(after[9]);
  after[9].decision.armed = true;
  after[10].decision.paced = true;
  after[11].decision.paced = true;
  after[11].trial = true;
  after[11].source = "marginalia";
  after[11].attempts = [attempt("marginalia")];
  handoff(set[0].rows[10]);
  handoff(set[0].rows[11]);
  const { overall, pre, post, sessions, exposed } = summarize(set);
  assert.equal(overall.after.trials, 2);
  assert.equal(pre.after.trials, 1);
  assert.equal(post.after.armed, 1);
  assert.equal(post.after.paced, 2);
  assert.equal(post.after.pacedTrials, 1);
  assert.equal(post.after.handoffs, 2);
  assert.equal(post.after.admissions, 34);
  assert.equal(post.after.bingCalls, 31);
  assert.equal(post.paired.bingAvoided, 1);
  assert.equal(exposed.before.n, 2);
  assert.equal(exposed.before.admissions, 4);
  assert.equal(exposed.after.admissions, 2);
  assert.equal(exposed.paired.bingToMarginalia, 1);
  assert.deepEqual(sessions[1].armedIds, ["q010"]);
  assert.deepEqual(sessions[1].pacedIds, ["q011", "q012"]);
  assert.deepEqual(sessions[1].pacedTrialIds, ["q012"]);
  after[9].decision.armed = false;
  assert.throws(() => inspect(set[1]));
  set[0].rows[9].decision.armed = true;
  assert.throws(() => inspect(set[0]));
  after[9].decision.armed = true;
  after[8].attempts[0].requestedWaitMs = 2000;
  assert.throws(() => inspect(set[1]));
});

test("include fast empties and exactly 5000 ms in failures, separating startup, Bing attempts and delivered sources", () => {
  const reports = order.map((_, slot) => session(slot));
  const rows = reports[1].rows;
  Object.assign(rows[0], { ms: 4999.999 });
  Object.assign(rows[1], { ms: 5000 });
  Object.assign(rows[8], { ms: 80, source: null, count: 0, error: "tool", attempts: [attempt("bing", "empty")] });
  const { sessions, overall, pre, post, exposed, exceptions } = summarize(reports);
  assert.equal(exposed.before.n, 0);
  assert.equal(exposed.after.p95, null);
  assert.equal(overall.after.n, 64);
  assert.equal(overall.after.hits, 63);
  assert.equal(overall.after.strict, 62);
  assert.equal(overall.after.bingCalls, 64);
  assert.equal(overall.after.bingWins, 63);
  assert.equal(overall.after.bingItems, 315);
  assert.equal(pre.after.strict, 31);
  assert.equal(post.after.strict, 31);
  assert.equal(sessions[1].setupMs, 1000);
  assert.equal(sessions[1].firstWithSetupMs, 5999.999);
  assert.equal(overall.paired.strictLost, 2);
  assert.deepEqual(
    exceptions.map((r) => [r.slot, r.id]),
    [
      [1, "q002"],
      [1, "q009"],
    ],
  );
});
