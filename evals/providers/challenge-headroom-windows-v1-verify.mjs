import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url)),
  root = resolve(here, "../..");
const read = (name) => JSON.parse(readFileSync(resolve(here, name), "utf8"));
const count = (values) => values.reduce((out, k) => ({ ...out, [k]: (out[k] ?? 0) + 1 }), {});
function metrics(rows) {
  const values = rows.map((r) => r.durationMs).sort((a, b) => a - b);
  return {
    total: rows.length,
    resultful: rows.filter((r) => r.resultCount > 0).length,
    resultfulUnder5s: rows.filter((r) => r.resultCount > 0 && r.durationMs < 5000).length,
    p50Ms: values[Math.ceil(rows.length * 0.5) - 1] ?? null,
    p95Ms: values[Math.ceil(rows.length * 0.95) - 1] ?? null,
    maxMs: values.at(-1) ?? null,
  };
}
function reduce(ledger, instrumented) {
  const attempts = ledger.flatMap((r) => r.attempts.map((a) => ({ ...a, window: r.window })));
  const events = [];
  if (instrumented)
    for (const a of attempts) {
      const n = a.phaseTimings?.validationTimeouts ?? 0;
      assert(Number.isSafeInteger(n) && n >= 0 && n <= 1);
      if (!n) continue;
      assert(["duckduckgo", "marginalia"].includes(a.provider) && a.status === "error");
      const r = ledger.find((r) => r.window === a.window && r.queryId === a.queryId && r.repetition === a.repetition);
      events.push({
        window: a.window,
        queryId: a.queryId,
        repetition: a.repetition,
        provider: a.provider,
        startedAt: a.startedAt,
        observedAt: a.finishedAt,
        durationMs: a.durationMs,
        count: n,
        status: a.status,
        phaseTimings: a.phaseTimings,
        selectedSource: r.source,
        resultCount: r.resultCount,
        runDurationMs: r.durationMs,
        resultfulUnder5s: r.resultCount > 0 && r.durationMs < 5000,
      });
    }
  const exposed = ledger.filter((r) =>
    events.some((e) => e.window === r.window && e.queryId === r.queryId && e.repetition === r.repetition),
  );
  const providers = ["duckduckgo", "marginalia", "bing"];
  return {
    overall: metrics(ledger),
    first: metrics(ledger.filter((r) => r.repetition === 1)),
    later: metrics(ledger.filter((r) => r.repetition > 1)),
    perQuery: Object.fromEntries(
      [...new Set(ledger.map((r) => r.queryId))].sort().map((q) => [q, metrics(ledger.filter((r) => r.queryId === q))]),
    ),
    perLocale: Object.fromEntries(
      [...new Set(ledger.map((r) => r.locale.language))]
        .sort()
        .map((q) => [q, metrics(ledger.filter((r) => r.locale.language === q))]),
    ),
    sources: count(ledger.map((r) => r.source)),
    sourceItems: Object.fromEntries(
      [...new Set(ledger.map((r) => r.source))]
        .sort()
        .map((p) => [p, ledger.filter((r) => r.source === p).reduce((n, r) => n + r.resultCount, 0)]),
    ),
    providerStates: Object.fromEntries(
      providers.map((p) => {
        const rows = attempts.filter((a) => a.provider === p);
        const keys = [...new Set(rows.flatMap((a) => Object.keys(a.phaseTimings ?? {})))].sort();
        return [
          p,
          {
            statuses: count(rows.map((a) => a.status)),
            cachedEmpty: rows.filter((a) => a.cachedEmpty).length,
            resumed: rows.filter((a) => a.resumed).length,
            requestedWaitMs: rows.filter((a) => "requestedWaitMs" in a).map((a) => a.requestedWaitMs),
            phaseFields: Object.fromEntries(
              keys.map((key) => {
                const values = rows.filter((a) => key in (a.phaseTimings ?? {})).map((a) => a.phaseTimings[key]);
                return [
                  key,
                  {
                    observations: values.length,
                    total: values.reduce((a, b) => a + b, 0),
                    maximum: Math.max(...values),
                  },
                ];
              }),
            ),
          },
        ];
      }),
    ),
    retryStarts: attempts.reduce((n, a) => n + (a.phaseTimings?.emptyRetries ?? 0), 0),
    validationTelemetryAvailable: instrumented,
    validationExposure: instrumented
      ? {
          timerExpiries: events.reduce((n, e) => n + e.count, 0),
          invocationRecords: events.length,
          timedEligibleInvocations: attempts.filter(
            (a) => ["duckduckgo", "marginalia"].includes(a.provider) && "urlValidationMs" in (a.phaseTimings ?? {}),
          ).length,
          affectedRuns: exposed.length,
          downstreamRecoveredRuns: exposed.filter((r) => r.resultCount > 0).length,
          withTimeout: metrics(exposed),
          withoutTimeout: metrics(ledger.filter((r) => !exposed.includes(r))),
          events,
        }
      : null,
    adverseRuns: ledger.filter((r) => r.resultCount === 0 || r.durationMs >= 5000),
    q002Paths: ledger.filter((r) => r.queryId === "q002"),
    ledger,
  };
}
function window(raw, label, instrumented) {
  assert.equal(raw.runs.length, 30);
  assert.equal(raw.mode, "fallback");
  assert.equal(raw.concurrency, 1);
  assert.equal(raw.delayMs, 1500);
  assert.equal(raw.repeats, 3);
  assert.equal(raw.maxAttempts, 100);
  assert(raw.network.requests <= 100 && raw.network.rejected >= 0 && raw.network.peakConcurrency <= 1);
  assert.equal(raw.cost.observedRequestCostUpperBound, 0);
  assert.equal(new Set(raw.runs.map((r) => `${r.queryId}/${r.repetition}`)).size, 30);
  const ledger = raw.runs.map((r) => {
    const locales = readFileSync(resolve(here, "wider-repeat-v1.jsonl"), "utf8")
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line).locale);
    assert.equal(r.locale.language, locales[Number(r.queryId.slice(1)) - 1]);
    const attempts = raw.attempts.filter((a) => a.queryId === r.queryId && a.repetition === r.repetition);
    const source = attempts.filter((a) => a.status === "ok" && a.resultCount > 0).at(-1)?.provider ?? "none";
    assert.equal(r.resultCount > 0, source !== "none");
    return { ...r, source, attempts, window: label };
  });
  return {
    startedAt: raw.startedAt,
    finishedAt: raw.finishedAt,
    network: raw.network,
    ...reduce(ledger, instrumented),
  };
}
function bingProfile(raw) {
  const rows = raw.attempts.filter((a) => a.provider === "bing" && a.phaseTimings).map((a) => a.phaseTimings);
  const fields = [
    "urlValidationMs",
    "dns4Ms",
    "dns6Ms",
    "socketLookupMs",
    "connectAndHeadersMs",
    "bodyMs",
    "parseMs",
    "waitMs",
  ];
  const stats = (values) => {
    values.sort((a, b) => a - b);
    return {
      observations: values.length,
      zero: values.filter((x) => x === 0).length,
      p50Ms: values[Math.ceil(values.length * 0.5) - 1] ?? null,
      p95Ms: values[Math.ceil(values.length * 0.95) - 1] ?? null,
      maxMs: values.at(-1) ?? null,
    };
  };
  return {
    timedInvocationRecords: rows.length,
    admittedTransportAttempts: rows.reduce((n, p) => n + p.transportAttempts, 0),
    dnsObservedRecords: rows.filter((p) => "dns4Ms" in p || "dns6Ms" in p).length,
    nearZeroPrecheckWithoutDns: rows.filter(
      (p) => "urlValidationMs" in p && p.urlValidationMs <= 1 && !("dns4Ms" in p) && !("dns6Ms" in p),
    ).length,
    socketLookupObservedRecords: rows.filter((p) => "socketLookupMs" in p).length,
    phases: Object.fromEntries(fields.map((key) => [key, stats(rows.filter((p) => key in p).map((p) => p[key]))])),
  };
}
const COUNTERS = ["validationReuseHits", "extendedValidationReuseHits", "recoveryTripsAvoided"];
function counterSummary(ledger, available) {
  if (!available) return null;
  const byProvider = Object.fromEntries(
    ["duckduckgo", "marginalia", "bing"].map((p) => [p, Object.fromEntries(COUNTERS.map((k) => [k, 0]))]),
  );
  const events = [];
  for (const r of ledger)
    for (const a of r.attempts) {
      const t = a.phaseTimings ?? {},
        counts = Object.fromEntries(COUNTERS.map((k) => [k, t[k] ?? 0]));
      assert(Object.values(counts).every((v) => Number.isSafeInteger(v) && v >= 0));
      assert(
        counts.extendedValidationReuseHits <= counts.validationReuseHits &&
          counts.validationReuseHits <= (t.transportAttempts ?? 0),
      );
      assert(counts.recoveryTripsAvoided <= 1);
      if (counts.recoveryTripsAvoided) assert(a.status === "ok" && a.resultCount > 0);
      for (const k of COUNTERS) byProvider[a.provider][k] += counts[k];
      if (Object.values(counts).some(Boolean))
        events.push({
          window: r.window,
          queryId: r.queryId,
          repetition: r.repetition,
          provider: a.provider,
          startedAt: a.startedAt,
          observedAt: a.finishedAt,
          durationMs: a.durationMs,
          status: a.status,
          resultCount: a.resultCount,
          counts,
          phaseTimings: t,
          selectedSource: r.source,
          runResultCount: r.resultCount,
          runDurationMs: r.durationMs,
          resultfulUnder5s: r.resultCount > 0 && r.durationMs < 5000,
        });
    }
  const cohort = (key) =>
    metrics(
      ledger.filter((r) =>
        events.some(
          (e) =>
            e.provider === "bing" &&
            e.counts[key] > 0 &&
            e.window === r.window &&
            e.queryId === r.queryId &&
            e.repetition === r.repetition,
        ),
      ),
    );
  return {
    totals: Object.fromEntries(COUNTERS.map((k) => [k, Object.values(byProvider).reduce((n, p) => n + p[k], 0)])),
    byProvider,
    bingCohorts: Object.fromEntries(COUNTERS.map((k) => [k, cohort(k)])),
    events,
  };
}
function observedWindow(raw, label, available = true) {
  assert.deepEqual(
    raw.runs.map((r) => `${r.queryId}/${r.repetition}`).sort(),
    [1, 2, 3]
      .flatMap((rep) => Array.from({ length: 10 }, (_, i) => `q${String(i + 1).padStart(3, "0")}/${rep}`))
      .sort(),
  );
  const w = window(raw, label, true);
  return {
    ...w,
    bingProfile: bingProfile(raw),
    reuseRecoveryTelemetryAvailable: available,
    reuseRecovery: counterSummary(w.ledger, available),
  };
}
function routeSummary(ledger) {
  const rows = ledger.map((r) => {
    const path = r.attempts.map((a) => a.provider),
      b = path.indexOf("bing"),
      m = path.indexOf("marginalia");
    const first = b >= 0 && (m < 0 || b < m),
      backoff = r.attempts.some((a) => a.provider === "duckduckgo" && a.status === "backoff");
    return {
      window: r.window,
      queryId: r.queryId,
      repetition: r.repetition,
      path,
      bingBeforeMarginalia: first,
      ddgBackoff: backoff,
      selectedSource: r.source,
      resultCount: r.resultCount,
      durationMs: r.durationMs,
      pacingMs: r.pacingMs,
      headroomMs: 5000 - r.durationMs,
      resultfulUnder5s: r.resultCount > 0 && r.durationMs < 5000,
    };
  });
  return {
    bingBeforeMarginaliaRuns: rows.filter((r) => r.bingBeforeMarginalia).length,
    laterDdgBackoffBingFirstRuns: rows.filter((r) => r.ddgBackoff && r.bingBeforeMarginalia).length,
    selectedMarginaliaAfterBingRuns: rows.filter(
      (r) => r.bingBeforeMarginalia && r.selectedSource === "marginalia" && r.resultCount > 0,
    ).length,
    rows,
  };
}
// Independent Node reduction, retaining the verified prior phase/counter reducers above.
const prefix = "challenge-headroom-windows-v1";
function observations(ledger) {
  const routes = routeSummary(ledger);
  const bingEmptyErrorPaths = ledger.flatMap((r) =>
    r.attempts.flatMap((a, i) =>
      a.provider === "bing" && ["empty", "error"].includes(a.status)
        ? [
            {
              window: r.window,
              queryId: r.queryId,
              repetition: r.repetition,
              bingStatus: a.status,
              marginaliaAttempted: r.attempts.slice(i + 1).some((a) => a.provider === "marginalia"),
              selectedSource: r.source,
              resultCount: r.resultCount,
              durationMs: r.durationMs,
              resultfulUnder5s: r.resultCount > 0 && r.durationMs < 5000,
            },
          ]
        : [],
    ),
  );
  return {
    routes,
    q002Headroom: routes.rows.filter((r) => r.queryId === "q002"),
    sourceCohorts: Object.fromEntries(
      [...new Set(ledger.map((r) => r.source))].sort().map((s) => [s, metrics(ledger.filter((r) => r.source === s))]),
    ),
    bingEmptyErrorPaths,
  };
}
function observed(raw, label) {
  const w = observedWindow(raw, label, true);
  return { ...w, observations: observations(w.ledger) };
}
function spacing(raw) {
  assert.equal(raw.length, 3);
  const gaps = raw.slice(1).map((r, i) => (Date.parse(r.startedAt) - Date.parse(raw[i].startedAt)) / 1000);
  assert(gaps.every((g) => g >= 300));
  raw.slice(1).forEach((r, i) => {
    assert(Date.parse(r.startedAt) > Date.parse(raw[i].finishedAt));
  });
  return gaps;
}
if (process.argv.includes("--fixtures")) {
  const row = (durationMs, resultCount) => ({
    window: 1,
    queryId: "q002",
    repetition: 1,
    durationMs,
    resultCount,
    pacingMs: 1500,
    source: resultCount ? "bing" : "none",
    attempts: [
      { provider: "duckduckgo", status: "backoff" },
      { provider: "bing", status: resultCount ? "ok" : "empty" },
    ],
  });
  const o = observations([row(4999, 1), row(5000, 1), row(1, 0)]);
  assert.deepEqual(
    o.q002Headroom.map((r) => r.headroomMs),
    [1, 0, 4999],
  );
  assert.deepEqual(
    o.q002Headroom.map((r) => r.resultfulUnder5s),
    [true, false, false],
  );
  const times = [0, 5, 10].map((m) => ({
    startedAt: `2026-12-28T20:${String(m).padStart(2, "0")}:00Z`,
    finishedAt: `2026-12-28T20:${String(m + 1).padStart(2, "0")}:00Z`,
  }));
  assert.deepEqual(spacing(times), [300, 300]);
  assert.throws(() => spacing(times.slice(1)));
  assert.throws(() => spacing([times[0], times[0], times[2]]));
  assert.throws(() => spacing([{ ...times[0], finishedAt: times[1].startedAt }, ...times.slice(1)]));
  const old = observed(read("challenge-headroom-v1-live.json"), "historical318");
  assert.equal(old.overall.resultfulUnder5s, 27);
  assert.equal(old.observations.q002Headroom[0].headroomMs, 2868);
  assert.equal(old.observations.routes.selectedMarginaliaAfterBingRuns, 1);
  console.log(
    "Independent strict-boundary, fast-empty, source/recovery, spacing/nonoverlap and retained prior-tail fixtures passed.",
  );
} else {
  const raw = [1, 2, 3].map((n) => read(`${prefix}-w${n}.json`));
  const windows = raw.map((r, i) => observed(r, i + 1));
  const ledger = windows.flatMap((w) => w.ledger);
  const expected = {
    windows,
    pooled: {
      ...reduce(ledger, true),
      bingProfile: bingProfile({ attempts: raw.flatMap((r) => r.attempts) }),
      reuseRecoveryTelemetryAvailable: true,
      reuseRecovery: counterSummary(ledger, true),
      observations: observations(ledger),
    },
    startSpacingsSeconds: spacing(raw),
    networkTotals: Object.fromEntries(
      ["requests", "failures", "rejected"].map((k) => [k, raw.reduce((n, r) => n + r.network[k], 0)]),
    ),
    historical: {
      initial318: observed(read("challenge-headroom-v1-live.json"), "historical318"),
      ...Object.fromEntries(
        [1, 2, 3].map((n) => [
          `window316_${n}`,
          observed(read(`reuse-recovery-windows-v1-w${n}.json`), `historical316_${n}`),
        ]),
      ),
    },
  };
  assert.deepEqual(read(`${prefix}-summary.json`), expected);
  const provenance = read(`${prefix}-provenance.json`);
  for (const [file, hash] of Object.entries(provenance.frozenIdentities))
    assert.equal(
      createHash("sha256")
        .update(readFileSync(resolve(root, file)))
        .digest("hex"),
      hash,
      file,
    );
  for (const [file, hash] of Object.entries(provenance.evidenceHashes))
    assert.equal(
      createHash("sha256")
        .update(readFileSync(resolve(here, file)))
        .digest("hex"),
      hash,
      file,
    );
  for (const r of raw) {
    assert.equal(r.corpus.sha256, provenance.frozenIdentities["evals/providers/wider-repeat-v1.jsonl"]);
    for (const [file, hash] of Object.entries(r.implementation))
      assert.equal(provenance.frozenIdentities[file], hash, file);
  }
  console.log(
    `Verified every window/pooled/historical metric, route, source, phase, counter, adverse search, ${Object.keys(provenance.frozenIdentities).length} frozen identities and ${Object.keys(provenance.evidenceHashes).length} evidence hashes.`,
  );
}
