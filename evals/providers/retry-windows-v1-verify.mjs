// Independent offline verification of raw v3 observations and Python aggregates.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const root = new URL("../../", import.meta.url);
const read = (name) => JSON.parse(readFileSync(new URL(name, root), "utf8"));
const prefix = "evals/providers/retry-windows-v1";
const count = (values) =>
  Object.fromEntries([...new Set(values)].map((v) => [v, values.filter((x) => x === v).length]));

function stats(rows) {
  const pct = (key, q) => {
    const v = rows.map((r) => r[key]).sort((a, b) => a - b);
    return v.length ? v[Math.ceil(q * v.length) - 1] : null;
  };
  const passed = rows.filter((r) => r.resultCount > 0 && r.durationMs < 5000).length;
  return {
    total: rows.length,
    resultful: rows.filter((r) => r.resultCount > 0).length,
    resultfulUnder5s: passed,
    rate: rows.length ? passed / rows.length : null,
    p50Ms: pct("durationMs", 0.5),
    p95Ms: pct("durationMs", 0.95),
    maxMs: pct("durationMs", 1),
    excludingPacingP95Ms: pct("durationMsExcludingPacing", 0.95),
  };
}

function ledger(raw, window) {
  return raw.runs.map((run) => {
    const path = raw.attempts
      .filter((a) => a.queryId === run.queryId && a.repetition === run.repetition)
      .map((a) => ({ window, ...a }));
    const positive = path.filter((a) => a.status === "ok");
    assert.equal(positive.length, run.resultCount ? 1 : 0);
    if (positive.length) assert.equal(positive[0].resultCount, run.resultCount);
    return {
      window,
      ...run,
      source: positive[0]?.provider ?? "none",
      path,
      handoffCount: path.filter((a) => a.status === "deferred").length,
      continuationRecords: path.filter((a) => a.resumed).length,
    };
  });
}

function checkStats(rows, expected) {
  for (const [key, value] of Object.entries(stats(rows))) assert.equal(expected[key], value, key);
}

function checkSources(rows, expected) {
  assert.deepEqual(expected.winningCalls, count(rows.map((r) => r.source)));
  const items = Object.fromEntries(
    [...new Set(rows.map((r) => r.source).filter((s) => s !== "none"))].map((name) => [
      name,
      rows.filter((r) => r.source === name).reduce((n, r) => n + r.resultCount, 0),
    ]),
  );
  assert.deepEqual(expected.returnedItems, items);
}

function checkBlock(rows, block) {
  checkStats(rows, block.overall);
  checkSources(rows, block.sources);
  for (const q of block.byQuery) {
    const selected = rows.filter((r) => r.queryId === q.queryId);
    checkStats(selected, q);
    checkSources(selected, q.sources);
  }
  for (const rep of block.byRepetition)
    checkStats(
      rows.filter((r) => r.repetition === rep.repetition),
      rep,
    );
  checkStats(
    rows.filter((r) => r.repetition === 1),
    block.firstRepetition,
  );
  checkStats(
    rows.filter((r) => r.repetition > 1),
    block.laterRepetitions,
  );
  const q002 = rows.filter((r) => r.queryId === "q002");
  for (const [key, subset] of Object.entries({
    overall: q002,
    firstUse: q002.filter((r) => r.repetition === 1),
    repeats: q002.filter((r) => r.repetition > 1),
    withHandoff: q002.filter((r) => r.handoffCount),
    withoutHandoff: q002.filter((r) => !r.handoffCount),
  }))
    checkStats(subset, block.q002[key]);
  assert.equal(block.q002.observations.length, q002.length);
  const attempts = rows.flatMap((r) => r.path),
    deferred = attempts.filter((a) => a.status === "deferred");
  assert.equal(block.activation.deferredRecords, deferred.length);
  assert.equal(block.activation.runsWithHandoff, rows.filter((r) => r.handoffCount).length);
  assert.equal(block.activation.resumedRecords, attempts.filter((a) => a.resumed).length);
  assert.equal(
    block.activation.resumedExecutionSegments,
    attempts.filter((a) => a.resumed && a.status !== "backoff" && !a.cachedEmpty).length,
  );
  assert.deepEqual(block.activation.requestedWaitHistogram, count(deferred.map((a) => String(a.requestedWaitMs))));
  assert.deepEqual(block.activation.byQuery, count(deferred.map((a) => a.queryId)));
  assert.equal(block.activationEvents.length, deferred.length);
  for (const event of block.activationEvents) {
    const row = rows.find(
      (r) => r.window === event.window && r.queryId === event.queryId && r.repetition === event.repetition,
    );
    const a = row.path.find((a) => a.status === "deferred" && a.finishedAt === event.observedAt);
    assert(a);
    assert(Number.isFinite(a.requestedWaitMs) && a.requestedWaitMs >= 0);
    assert.deepEqual(event.initialSegment, a);
    assert.equal(event.requestedWaitMs, a.requestedWaitMs);
    const after = row.path.slice(row.path.indexOf(a) + 1);
    assert.deepEqual(
      event.peerOutcomes,
      after.filter((x) => x.provider !== a.provider),
    );
    assert.deepEqual(
      event.resumedRecords,
      after.filter((x) => x.provider === a.provider && x.resumed),
    );
    assert.equal(event.selectedSource, row.source);
    assert.equal(event.resultCount, row.resultCount);
    assert.equal(event.runDurationMs, row.durationMs);
    assert.equal(event.resultfulUnder5s, row.resultCount > 0 && row.durationMs < 5000);
  }
  for (const [name, expected] of Object.entries(block.providers)) {
    const a = attempts.filter((x) => x.provider === name);
    assert.equal(expected.records, a.length);
    assert.equal(
      expected.logicalInvocations,
      a.filter((x) => x.status !== "backoff" && !x.cachedEmpty && !x.resumed).length,
    );
    assert.equal(expected.resumedRecords, a.filter((x) => x.resumed).length);
    assert.equal(
      expected.resumedExecutionSegments,
      a.filter((x) => x.resumed && x.status !== "backoff" && !x.cachedEmpty).length,
    );
    assert.equal(
      expected.transportAttempts,
      a.reduce((n, x) => n + (x.phaseTimings?.transportAttempts ?? 0), 0),
    );
    assert.equal(expected.cachedEmpty, a.filter((x) => x.cachedEmpty).length);
    for (const status of ["ok", "empty", "error", "backoff", "deferred"])
      assert.equal(expected[status], a.filter((x) => x.status === status).length);
  }
  const adverse = rows.filter((r) => !r.resultCount || r.durationMs >= 5000);
  assert.equal(block.adverseObservations.length, adverse.length);
  for (const r of adverse)
    assert(
      block.adverseObservations.some(
        (a) =>
          a.window === r.window &&
          a.queryId === r.queryId &&
          a.repetition === r.repetition &&
          a.durationMs === r.durationMs &&
          a.resultCount === r.resultCount,
      ),
    );
}

function fixtures() {
  const run = { queryId: "q002", repetition: 1, resultCount: 1, durationMs: 4999, durationMsExcludingPacing: 1999 };
  const a = (provider, status, extra = {}) => ({
    provider,
    status,
    queryId: "q002",
    repetition: 1,
    resultCount: status === "ok" ? 1 : 0,
    ...extra,
  });
  const deferred = a("marginalia", "deferred", { requestedWaitMs: 2000 });
  let rows = ledger({ runs: [run], attempts: [deferred, a("bing", "ok")] }, 1);
  assert.equal(rows[0].source, "bing");
  assert.equal(rows[0].handoffCount, 1);
  assert.equal(rows[0].continuationRecords, 0);
  rows = ledger({ runs: [run], attempts: [deferred, a("bing", "empty"), a("marginalia", "ok", { resumed: true })] }, 1);
  assert.equal(rows[0].source, "marginalia");
  assert.equal(rows[0].continuationRecords, 1);
  assert.equal(rows[0].path.filter((a) => a.status !== "backoff" && !a.cachedEmpty && !a.resumed).length, 2);
  rows = ledger(
    {
      runs: [{ ...run, resultCount: 0 }],
      attempts: [deferred, a("bing", "empty"), a("marginalia", "empty", { resumed: true, cachedEmpty: true })],
    },
    1,
  );
  assert.equal(rows[0].source, "none");
  assert.equal(rows[0].continuationRecords, 1);
  assert.equal(rows[0].path.filter((a) => a.resumed && a.status !== "backoff" && !a.cachedEmpty).length, 0);
  assert.equal(stats([run, { ...run, durationMs: 5000 }]).resultfulUnder5s, 1);
  assert.equal(stats([]).p95Ms, null);
  console.log("Offline activation/resumption/cache/source and strict-threshold fixtures passed.");
}

function phaseSummary(attempts) {
  const fields = [
    "urlValidationMs",
    "dns4Ms",
    "dns6Ms",
    "socketLookupMs",
    "connectAndHeadersMs",
    "bodyMs",
    "waitMs",
    "parseMs",
  ];
  const distribution = (values) => {
    values.sort((a, b) => a - b);
    const pct = (q) => (values.length ? values[Math.ceil(q * values.length) - 1] : null);
    return {
      observed: values.length,
      zero: values.filter((v) => v === 0).length,
      p50Ms: pct(0.5),
      p95Ms: pct(0.95),
      maxMs: pct(1),
    };
  };
  const phases = (rows) =>
    Object.fromEntries(
      fields.map((k) => [k, distribution(rows.filter((a) => k in a.phaseTimings).map((a) => a.phaseTimings[k]))]),
    );
  return Object.fromEntries(
    ["duckduckgo", "marginalia", "bing"].map((provider) => {
      const rows = attempts.filter((a) => a.provider === provider && a.phaseTimings?.transportAttempts > 0);
      const groups = { dnsObserved: [], nearZeroNoDns: [], otherNoDns: [] };
      const observations = rows.map((a) => {
        const t = a.phaseTimings;
        const cohort =
          "dns4Ms" in t || "dns6Ms" in t
            ? "dnsObserved"
            : typeof t.urlValidationMs === "number" && t.urlValidationMs <= 1
              ? "nearZeroNoDns"
              : "otherNoDns";
        groups[cohort].push(a);
        return {
          ...Object.fromEntries(
            ["window", "queryId", "repetition", "provider", "status", "durationMs", "phaseTimings", "resumed"]
              .filter((k) => k in a)
              .map((k) => [k, a[k]]),
          ),
          cohort,
        };
      });
      return [
        provider,
        {
          transportBearingInvocationRecords: rows.length,
          transportAttempts: rows.reduce((n, a) => n + a.phaseTimings.transportAttempts, 0),
          phases: phases(rows),
          cohorts: Object.fromEntries(
            Object.entries(groups).map(([k, v]) => [k, { records: v.length, phases: phases(v) }]),
          ),
          observations,
        },
      ];
    }),
  );
}
function checkPhases(attempts, exported) {
  assert.deepEqual(exported, phaseSummary(attempts));
}
function phaseFixtures() {
  const make = (t) => ({ provider: "bing", phaseTimings: t });
  const fixture = phaseSummary([
    make({ transportAttempts: 2, urlValidationMs: 0, dns4Ms: 0 }),
    make({ transportAttempts: 1, urlValidationMs: 1 }),
    make({ transportAttempts: 1, urlValidationMs: 3 }),
    make({ transportAttempts: 1 }),
    { provider: "bing", status: "empty", cachedEmpty: true },
  ]);
  assert.equal(fixture.bing.transportBearingInvocationRecords, 4);
  assert.equal(fixture.bing.transportAttempts, 5);
  assert.equal(fixture.bing.cohorts.dnsObserved.records, 1);
  assert.equal(fixture.bing.cohorts.nearZeroNoDns.records, 1);
  assert.equal(fixture.bing.cohorts.otherNoDns.records, 2);
  assert.deepEqual(fixture.marginalia.phases.dns4Ms, { observed: 0, zero: 0, p50Ms: null, p95Ms: null, maxMs: null });
  assert.equal(fixture.bing.phases.dns4Ms.observed, 1);
  console.log(
    "Offline missing/zero DNS, near-zero/other cohorts, multi-hop and transport-denominator fixtures passed.",
  );
}
retryFixtures();
phaseFixtures();
fixtures();
if (!process.argv.includes("--fixtures-only")) {
  const report = read(`${prefix}-summary.json`),
    rows = [],
    starts = [];
  const allAttempts = [];
  for (let i = 1; i <= 3; i++) {
    const raw = read(`${prefix}-w${i}.json`),
      selected = ledger(raw, i);
    assert.equal(raw.evidenceVersion, 3);
    assert.equal(raw.runs.length, 30);
    assert.equal(raw.delayMs, 1500);
    assert.equal(raw.concurrency, 1);
    assert.equal(raw.repeats, 3);
    assert(raw.network.requests <= 100);
    assert.equal(raw.cost.reservedUpperBound, 0);
    rows.push(...selected);
    starts.push(Date.parse(raw.startedAt));
    checkBlock(selected, report.windows[i - 1]);
    const attempts = raw.attempts.map((a) => ({ window: i, ...a }));
    allAttempts.push(...attempts);
    checkPhases(attempts, report.windows[i - 1].phaseSummary);
    checkRetry(selected, attempts, report.windows[i - 1].retrySummary);
    assert.deepEqual(report.windows[i - 1].network, raw.network);
  }
  checkBlock(rows, report.pooled);
  checkPhases(allAttempts, report.pooled.phaseSummary);
  checkRetry(rows, allAttempts, report.pooled.retrySummary);
  assert.equal(report.runLedger.length, 90);
  for (const row of rows) {
    const exported = report.runLedger.find(
      (r) => r.window === row.window && r.queryId === row.queryId && r.repetition === row.repetition,
    );
    for (const key of ["source", "handoffCount", "continuationRecords", "durationMs", "resultCount"])
      assert.equal(exported[key], row[key]);
  }
  const gaps = starts.slice(1).map((start, i) => (start - starts[i]) / 1000);
  assert(gaps.every((gap) => gap >= 300));
  assert.deepEqual(report.startSpacingSeconds, gaps);
  for (const h of report.historicalComparisons)
    checkBlock(
      h.receipts.flatMap((f, i) => ledger(read(f), i + 1)),
      h,
    );
  for (const h of report.historicalComparisons)
    checkPhases(
      h.receipts.flatMap((f, i) => read(f).attempts.map((a) => ({ window: i + 1, ...a }))),
      h.phaseSummary,
    );
  for (const h of report.historicalComparisons)
    if (h.retrySummary !== null)
      checkRetry(
        h.receipts.flatMap((f, i) => ledger(read(f), i + 1)),
        h.receipts.flatMap((f, i) => read(f).attempts.map((a) => ({ window: i + 1, ...a }))),
        h.retrySummary,
      );
  const provenance = read(`${prefix}-provenance.json`);
  for (const [file, expected] of Object.entries(provenance.hashes))
    assert.equal(
      createHash("sha256")
        .update(readFileSync(new URL(file, root)))
        .digest("hex"),
      expected,
      file,
    );
  console.log(
    "Independent window/pooled/query/repetition/q002, activation/source/segment, historical and provenance verification passed.",
  );
}

function retrySummary(rows, attempts) {
  const events = [],
    zeroRetryCleanEmpty = [],
    keys = new Set();
  const key = (a) => `${a.window}:${a.queryId}:${a.repetition}`;
  for (const a of attempts.filter((a) => a.provider === "bing")) {
    const t = a.phaseTimings ?? {},
      n = t.emptyRetries ?? 0;
    assert(Number.isSafeInteger(n) && n >= 0 && n <= 1);
    if (!n) {
      if (a.status === "empty")
        zeroRetryCleanEmpty.push({
          window: a.window,
          queryId: a.queryId,
          repetition: a.repetition,
          durationMs: a.durationMs,
        });
      continue;
    }
    const row = rows.find((r) => key(r) === key(a));
    assert(row);
    assert(!keys.has(key(a)));
    keys.add(key(a));
    assert(["ok", "empty", "error"].includes(a.status));
    const recovered = a.status === "ok" && a.resultCount > 0;
    events.push({
      window: a.window,
      queryId: a.queryId,
      repetition: a.repetition,
      startedAt: a.startedAt ?? null,
      observedAt: a.finishedAt ?? null,
      retryStarts: n,
      transportAttempts: t.transportAttempts ?? 0,
      waitPhaseMs: t.waitMs ?? null,
      providerStatus: a.status,
      providerResultCount: a.resultCount,
      providerDurationMs: a.durationMs,
      selectedSource: row.source,
      searchOutcome: row.outcome ?? null,
      runResultCount: row.resultCount,
      runDurationMs: row.durationMs,
      providerRecovered: recovered,
      selectedBingWin: recovered && row.source === "bing" && row.resultCount > 0,
      downstreamRecovered: a.status !== "ok" && row.resultCount > 0,
      resultfulUnder5s: row.resultCount > 0 && row.durationMs < 5000,
      phaseTimings: t,
    });
  }
  return {
    starts: events.reduce((n, e) => n + e.retryStarts, 0),
    invocationRecords: events.length,
    providerRecovered: events.filter((e) => e.providerRecovered).length,
    selectedBingWins: events.filter((e) => e.selectedBingWin).length,
    stillEmpty: events.filter((e) => e.providerStatus === "empty").length,
    retryErrors: events.filter((e) => e.providerStatus === "error").length,
    downstreamRecovered: events.filter((e) => e.downstreamRecovered).length,
    resultfulUnder5sAfterRetry: events.filter((e) => e.resultfulUnder5s).length,
    zeroRetryCleanEmpty,
    withRetry: stats(rows.filter((r) => keys.has(key(r)))),
    withoutRetry: stats(rows.filter((r) => !keys.has(key(r)))),
    events,
  };
}
function checkRetry(rows, attempts, exported) {
  assert.deepEqual(exported, retrySummary(rows, attempts));
}
function retryFixtures() {
  const runs = Array.from({ length: 5 }, (_, i) => ({
    queryId: `q00${i + 1}`,
    repetition: 1,
    resultCount: [1, 1, 0, 0, 1][i],
    durationMs: [4999, 5000, 1000, 100, 100][i],
    durationMsExcludingPacing: [4999, 5000, 1000, 100, 100][i],
    outcome: "fixture",
  }));
  const a = (i, provider, status, counter, hops) => ({
    window: 1,
    queryId: `q00${i}`,
    repetition: 1,
    provider,
    status,
    resultCount: status === "ok" ? 1 : 0,
    durationMs: 10,
    startedAt: "first",
    finishedAt: "last",
    phaseTimings: { transportAttempts: hops, ...(counter ? { emptyRetries: counter, waitMs: 250 } : {}) },
  });
  const attempts = [
    a(1, "bing", "ok", 1, 2),
    a(2, "bing", "empty", 1, 2),
    a(2, "marginalia", "ok", 0, 1),
    a(3, "bing", "error", 1, 1),
    a(4, "bing", "empty", 0, 1),
    a(5, "bing", "ok", 0, 1),
  ];
  const block = retrySummary(ledger({ runs, attempts }, 1), attempts);
  assert.equal(block.starts, 3);
  assert.equal(block.invocationRecords, 3);
  assert.equal(block.providerRecovered, 1);
  assert.equal(block.selectedBingWins, 1);
  assert.equal(block.stillEmpty, 1);
  assert.equal(block.retryErrors, 1);
  assert.equal(block.downstreamRecovered, 1);
  assert.equal(block.resultfulUnder5sAfterRetry, 1);
  assert.equal(block.zeroRetryCleanEmpty.length, 1);
  assert.equal(block.withRetry.total, 3);
  assert.equal(block.withoutRetry.total, 2);
  assert.equal(block.events[2].transportAttempts, 1);
  assert.equal(retrySummary([], []).withRetry.p95Ms, null);
  console.log("Retry recovery/downstream/error/admission/no-retry and strict-threshold fixtures passed.");
}
