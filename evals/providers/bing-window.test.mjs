import assert from "node:assert/strict";
import test from "node:test";
import { compareWindows, inspectPanel, metrics, verifySchedule, builds, corpus, order, read } from "./bing-window.mjs";
import { diagnostic, observeBing } from "./bing-window-live.mjs";

const stamp = (offset) => new Date(Date.UTC(2026, 11, 29) + offset).toISOString();
const network = { requests: 10, peakConcurrency: 1, failures: 0, rejected: 0 };
const hit = { provider: "bing", status: "ok", resultCount: 2 };
const budget = { ready: true, provider: "bing", hint: "normal", timeout: false, timers: [15000, 2000] };
function panel(slot = 0) {
  const arm = order[slot];
  const start = Math.floor(slot / 2) * 1800000 + (slot % 2) * 150000;
  const runs = Array.from({ length: 10 }, (_, i) => ({
    queryId: `q${String(i + 1).padStart(3, "0")}`,
    repetition: 1,
    durationMs: 1800,
    pacingMs: 1500,
    durationMsExcludingPacing: 300,
    resultCount: 2,
    startedAt: stamp(start + 2000 * i),
    finishedAt: stamp(start + 2000 * i + 1800),
  }));
  return {
    slot,
    arm,
    ...builds[arm],
    corpus,
    node: "v24.22.0",
    startedAt: stamp(start),
    finishedAt: stamp(start + 20000),
    network: { ...network },
    mode: "fallback",
    concurrency: 1,
    delayMs: 1500,
    repeats: 1,
    maxAttempts: 30,
    runs,
    attempts: runs.map(({ queryId }) => ({ ...hit, queryId })),
    bing: runs.map(({ queryId }) => ({ ...budget, queryId })),
    diagnostic: {
      network: { ...network, requests: 1 },
      runs: [
        {
          queryId: ["q005", "q009", "q001", "q010"][Math.floor(slot / 2)],
          resultCount: 0,
          durationMs: 200,
          attempts: [{ provider: "marginalia", status: "empty", resultCount: 0 }],
        },
      ],
      bing: [],
    },
  };
}
test("counts actual Bing calls separately from winning searches, item totals and strict hits", () => {
  const rows = [
    { resultCount: 2, durationMs: 4999, durationMsExcludingPacing: 3499, attempts: [hit], bing: budget },
    {
      resultCount: 3,
      durationMs: 5000,
      durationMsExcludingPacing: 3500,
      attempts: [
        { provider: "bing", status: "empty", resultCount: 0 },
        { provider: "marginalia", status: "ok", resultCount: 3 },
      ],
      bing: { ...budget, hint: "recent-success", timers: [15000, 1800] },
    },
    {
      resultCount: 0,
      durationMs: 100,
      durationMsExcludingPacing: 100,
      attempts: [{ provider: "bing", status: "backoff", resultCount: 0 }],
    },
  ];
  const s = metrics(rows);
  assert.deepEqual(
    [s.hits, s.strict, s.withoutPacing, s.p95, s.bingCalls, s.bingWins, s.recent],
    [2, 1, 2, 5000, 2, 1, 1],
  );
  assert.deepEqual(s.sources, { bing: 2, marginalia: 3 });
});
test("pairs by window and query even when process order flips, without counting diagnostic results", () => {
  const reports = order.map((_, i) => panel(i));
  const after = reports[2];
  Object.assign(after.runs[3], { resultCount: 0 });
  Object.assign(after.attempts[3], { status: "error", resultCount: 0 });
  Object.assign(reports[0].runs[0], { durationMs: 5000, durationMsExcludingPacing: 3500 });
  const result = compareWindows(reports);
  assert.deepEqual(result.changes, { gained: 0, lost: 1, strictGained: 1, strictLost: 1 });
  assert.equal(result.before.n, 40);
  assert.equal(result.after.hits, 39);
  assert.deepEqual(result.paired, {
    faster: 1,
    slower: 0,
    tied: 39,
    sourceChanges: 0,
    itemChanges: [{ window: 2, queryId: "q004", before: 2, after: 0 }],
  });
});
test("reconstructs the published comparison and isolates the single lower item count", () => {
  const reports = order.map((_, i) => read(i));
  const { before, after, paired } = compareWindows(reports);
  assert.deepEqual(paired, {
    faster: 22,
    slower: 18,
    tied: 0,
    sourceChanges: 0,
    itemChanges: [{ window: 4, queryId: "q010", before: 10, after: 1 }],
  });
  assert.deepEqual(before.adjustedMs, { median: 175, p95: 617, max: 690 });
  assert.deepEqual(after.adjustedMs, { median: 179, p95: 607, max: 730 });
  for (const s of [before, after]) {
    assert.deepEqual([s.hits, s.strict, s.bingCalls, s.bingWins, s.normal], [40, 40, 40, 40, 40]);
    assert.deepEqual(s.firstTimers, [2000]);
  }
  assert.deepEqual([before.sources, after.sources], [{ bing: 400 }, { bing: 391 }]);
  assert.deepEqual(
    reports.map((r) => r.diagnostic?.bing[0]?.timers[1] ?? null),
    [null, 2799, null, null, 2799, null, 3099, 2799],
  );
});
test("rejects order, spacing, build, request limit, query, timing, source or observation drift", () => {
  const reports = order.map((_, i) => panel(i));
  verifySchedule(reports);
  for (const edit of [
    (r) => (r[1].arm = "before"),
    (r) => (r[2].startedAt = stamp(1799999)),
    (r) => (r[1].startedAt = stamp(139999)),
    (r) => r.pop(),
  ]) {
    const changed = structuredClone(reports);
    edit(changed);
    assert.throws(() => verifySchedule(changed));
  }
  for (const edit of [
    (p) => (p.build = "other"),
    (p) => (p.corpus = "other"),
    (p) => (p.network.requests = 31),
    (p) => (p.network.peakConcurrency = 2),
    (p) => (p.runs[0].queryId = "q002"),
    (p) => p.runs[0].pacingMs--,
    (p) => p.attempts[0].resultCount++,
    (p) => p.bing.pop(),
    (p) => (p.bing[0].timers = [800]),
    (p) => (p.bing[0].hint = "recent-success"),
    (p) => (p.diagnostic.network.requests = 6),
    (p) => p.diagnostic.runs.push(p.diagnostic.runs[0]),
  ]) {
    const p = panel();
    edit(p);
    assert.throws(() => inspectPanel(p));
  }
});
test("rejects unsupported recent success and accepts a real hit followed by a shorter first timer", () => {
  const p = panel(1);
  Object.assign(p.bing[0], { hint: "recent-success", timers: [15000, 1800] });
  assert.throws(() => inspectPanel(p));
  p.attempts[0] = { provider: "marginalia", status: "ok", resultCount: 2, queryId: "q001" };
  p.diagnostic = null;
  p.bing.shift();
  Object.assign(p.bing[0], { hint: "recent-success", timers: [15000, 1800] });
  assert.equal(metrics(inspectPanel(p)).recent, 1);
});
test("varies the supplemental query by window and keeps block information without error text", async () => {
  const rows = await diagnostic({
    probe: 8,
    queries: Array.from({ length: 10 }, (_, i) => ({ query: String(i + 1), locale: "en" })),
    providers: [{ name: "bing" }, { name: "marginalia" }],
    healthTracker: {},
    resolveBenchmarkLocale: () => ({}),
    sleep: async (ms) => assert.equal(ms, 1500),
    executeProviderSearch: async ({ onAttempt }) => {
      onAttempt({
        provider: "marginalia",
        status: "error",
        resultCount: 0,
        error: "marginalia served a bot-check page",
      });
      return [];
    },
  });
  assert.equal(rows[0].queryId, "q009");
  assert.equal(rows[0].attempts[0].error, "challenge");
  assert.ok(!JSON.stringify(rows).includes("bot-check"));
});
test("observes the actual first timeout and forwards the recovery hint without recording the query", async () => {
  const events = [];
  const watched = observeBing(
    {
      name: "bing",
      async execute(...args) {
        assert.equal(args[5], "dns-pressure");
        AbortSignal.timeout(15000);
        AbortSignal.timeout(3376);
        return [];
      },
    },
    events,
    new Map([["private", "q003"]]),
  );
  await watched.execute("private", {}, undefined, true, performance.now() + 3976, "dns-pressure");
  assert.deepEqual(events, [{ ...budget, queryId: "q003", hint: "dns-pressure", timers: [15000, 3376] }]);
});
test("only follows a real Marginalia hit and shares that tracker with the separate Bing-first check", async () => {
  for (const resultCount of [0, 1]) {
    const calls = [];
    const tracker = {};
    const rows = await diagnostic({
      queries: Array.from({ length: 10 }, (_, i) => ({ query: String(i + 1), locale: "en" })),
      providers: [{ name: "bing" }, { name: "marginalia" }],
      healthTracker: tracker,
      resolveBenchmarkLocale: () => ({ market: "en-US", acceptLanguage: "en" }),
      sleep: async (ms) => assert.equal(ms, 1500),
      executeProviderSearch: async (opts) => {
        assert.equal(opts.healthTracker, tracker);
        calls.push([opts.query, ...opts.providers.map((p) => p.name)]);
        opts.onAttempt({ provider: opts.providers[0].name, status: resultCount ? "ok" : "empty", resultCount });
        return resultCount ? [{ title: "private", url: "private" }] : [];
      },
    });
    assert.deepEqual(
      calls,
      resultCount
        ? [
            ["5", "marginalia"],
            ["2", "bing", "marginalia"],
          ]
        : [["5", "marginalia"]],
    );
    assert.equal(rows.length, calls.length);
    assert.ok(!JSON.stringify(rows).includes("private"));
  }
});
