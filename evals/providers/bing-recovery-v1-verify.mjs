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
  assert(raw.network.requests <= 100 && raw.network.rejected === 0 && raw.network.peakConcurrency <= 1);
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
function historical(raw, label) {
  const w = window(raw, label, true);
  return {
    overall: w.overall,
    first: w.first,
    later: w.later,
    q002: w.perQuery.q002,
    sources: w.sources,
    sourceItems: w.sourceItems,
    network: raw.network,
    validationTimerExpiries: w.validationExposure.timerExpiries,
    bingProfile: bingProfile(raw),
  };
}
if (process.argv.includes("--fixtures")) {
  const p = bingProfile({
    attempts: [
      { provider: "bing", phaseTimings: { transportAttempts: 2, urlValidationMs: 0, dns4Ms: 0 } },
      { provider: "bing", phaseTimings: { transportAttempts: 1, urlValidationMs: 0 } },
      { provider: "bing", phaseTimings: { transportAttempts: 1, bodyMs: 2 } },
      { provider: "bing", cachedEmpty: true },
    ],
  });
  assert.deepEqual(
    [p.timedInvocationRecords, p.admittedTransportAttempts, p.dnsObservedRecords, p.nearZeroPrecheckWithoutDns],
    [3, 4, 1, 1],
  );
  assert.equal(p.phases.dns4Ms.zero, 1);
  assert.equal(p.phases.dns6Ms.p95Ms, null);
  assert.equal(bingProfile({ attempts: [] }).timedInvocationRecords, 0);
  assert.equal(
    metrics([
      { durationMs: 4999, resultCount: 1 },
      { durationMs: 5000, resultCount: 1 },
      { durationMs: 1, resultCount: 0 },
    ]).resultfulUnder5s,
    1,
  );
  const h = historical(read("validation-bound-windows-v1-w2.json"), "window2");
  assert.equal(h.overall.resultful, 1);
  assert.equal(h.overall.resultfulUnder5s, 0);
  assert.equal(h.validationTimerExpiries, 10);
  console.log("Independent phase/missing/zero/multi-hop/boundary and adverse historical fixtures passed.");
  process.exit(0);
}
const raw = read("bing-recovery-v1-live.json"),
  actual = read("bing-recovery-v1-summary.json"),
  provenance = read("bing-recovery-v1-provenance.json");
assert.deepEqual(actual.current, window(raw, "current", true));
assert.deepEqual(actual.bingProfile, bingProfile(raw));
for (const n of [1, 2, 3])
  assert.deepEqual(
    actual.historical[`window${n}`],
    historical(read(`validation-bound-windows-v1-w${n}.json`), `window${n}`),
  );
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
for (const [file, hash] of Object.entries(raw.implementation)) assert.equal(provenance.frozenIdentities[file], hash);
assert.equal(raw.corpus.sha256, provenance.frozenIdentities["evals/providers/wider-repeat-v1.jsonl"]);
console.log(
  `Verified all current/historical outcome/source/state/event/phase reductions and ${Object.keys(provenance.frozenIdentities).length} frozen identities plus ${Object.keys(provenance.evidenceHashes).length} evidence hashes.`,
);
