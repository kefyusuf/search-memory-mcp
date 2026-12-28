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
if (process.argv.includes("--fixtures")) {
  const fixture = (durationMs, resultCount, validationTimeouts) => ({
    window: 1,
    queryId: "q002",
    repetition: 1,
    durationMs,
    resultCount,
    source: resultCount ? "bing" : "none",
    locale: { language: "en" },
    attempts: [
      {
        provider: "marginalia",
        status: "error",
        queryId: "q002",
        repetition: 1,
        startedAt: "2026-12-28T00:00:00Z",
        finishedAt: "2026-12-28T00:00:01Z",
        durationMs: 1000,
        phaseTimings: {
          transportAttempts: 1,
          urlValidationMs: 1000,
          ...(validationTimeouts === undefined ? {} : { validationTimeouts }),
        },
      },
    ],
  });
  assert.equal(reduce([fixture(4999, 1, 1)], true).validationExposure.downstreamRecoveredRuns, 1);
  assert.equal(reduce([fixture(5000, 1, 1)], true).validationExposure.withTimeout.resultfulUnder5s, 0);
  assert.equal(reduce([fixture(1, 0, 1)], true).validationExposure.downstreamRecoveredRuns, 0);
  assert.equal(reduce([fixture(1000, 1)], true).validationExposure.timerExpiries, 0);
  assert.equal(reduce([fixture(1000, 1)], false).validationExposure, null);
  assert.equal(reduce([fixture(1000, 1, 1)], true).validationExposure.withoutTimeout.p95Ms, null);
  for (const value of [true, -1, 0.5, 2]) assert.throws(() => reduce([fixture(1000, 1, value)], true));
  const historical = window(read("initial-validation-v1-live.json"), "historical", false);
  assert.equal(historical.q002Paths[0].locale.language, "tr");
  assert.deepEqual(Object.fromEntries(Object.entries(historical.perLocale).map(([key, value]) => [key, value.total])), {
    en: 15,
    tr: 15,
  });
  console.log(
    "Independent exact-counter, missing/historical, empty, strict-boundary and malformed-counter fixtures passed.",
  );
  process.exit(0);
}
const actual = read("validation-bound-windows-v1-summary.json");
const provenance = read("validation-bound-windows-v1-provenance.json");
for (const [file, hash] of Object.entries(provenance.frozenIdentities))
  assert.equal(
    createHash("sha256")
      .update(readFileSync(resolve(root, file)))
      .digest("hex"),
    hash,
    file,
  );
for (const [file, hash] of Object.entries(provenance.evidenceHashes ?? {}))
  assert.equal(
    createHash("sha256")
      .update(readFileSync(resolve(here, file)))
      .digest("hex"),
    hash,
    file,
  );
const raw = [1, 2, 3].map((n) => read(`validation-bound-windows-v1-w${n}.json`));
const windows = raw.map((r, n) => window(r, n + 1, true));
assert.deepEqual(actual.windows, windows);
assert.deepEqual(
  actual.pooled,
  reduce(
    windows.flatMap((w) => w.ledger),
    true,
  ),
);
const spacings = [1, 2].map((n) => (Date.parse(raw[n].startedAt) - Date.parse(raw[n - 1].startedAt)) / 1000);
assert(spacings.every((s) => s >= 300));
assert([1, 2].every((n) => Date.parse(raw[n].startedAt) > Date.parse(raw[n - 1].finishedAt)));
assert.deepEqual(actual.startSpacingsSeconds, spacings);
assert.deepEqual(
  actual.networkTotals,
  Object.fromEntries(["requests", "failures", "rejected"].map((k) => [k, raw.reduce((n, r) => n + r.network[k], 0)])),
);
for (const r of raw) {
  for (const [file, hash] of Object.entries(r.implementation)) assert.equal(provenance.frozenIdentities[file], hash);
  assert.equal(r.corpus.sha256, provenance.frozenIdentities["evals/providers/wider-repeat-v1.jsonl"]);
}
for (const [label, file] of [
  ["initialBoundPanel", "initial-validation-v1-live.json"],
  ...[1, 2, 3].map((n) => [`preBoundWindow${n}`, `retry-windows-v1-w${n}.json`]),
])
  assert.deepEqual(actual.historical[label], window(read(file), label, false));
assert.equal(
  metrics([
    { durationMs: 4999, resultCount: 1 },
    { durationMs: 5000, resultCount: 1 },
    { durationMs: 1, resultCount: 0 },
  ]).resultfulUnder5s,
  1,
);
assert.equal(metrics([]).p95Ms, null);
console.log(
  `Verified all window/pooled/historical exposure, source, phase and run reductions; ${Object.keys(provenance.frozenIdentities).length} frozen identities.`,
);
