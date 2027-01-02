import assert from "node:assert/strict";
import test from "node:test";
import { createRpcTimingObserver } from "./client-rpc-timing.mjs";

test("preserves wait handoff and resumed-segment metadata without exporting continuation details", () => {
  const observe = createRpcTimingObserver();
  observe("client", { id: 10, method: "tools/call", params: { name: "web_search" } });
  const row = observe("server", {
    id: 10,
    result: {
      structuredContent: {
        results: [],
        providerAttempts: [
          { provider: "marginalia", status: "deferred", requestedWaitMs: 2000, continuationUrl: "private-token" },
          { provider: "marginalia", status: "empty", resumed: true, requestedWaitMs: "private-token" },
        ],
      },
    },
  });
  assert.deepEqual(row.providerAttempts, [
    { provider: "marginalia", status: "deferred", requestedWaitMs: 2000 },
    { provider: "marginalia", status: "empty", resumed: true },
  ]);
  assert.doesNotMatch(JSON.stringify(row), /private-token|continuationUrl/);
});

test("correlates out-of-order responses with monotonic tool durations, never model wall time", () => {
  let now = 0;
  const observe = createRpcTimingObserver({ now: () => now });
  observe("client", { id: 1, method: "initialize" });
  now = 2;
  observe("client", { id: 2, method: "tools/call", params: { name: "web_search" } });
  now = 12;
  assert.equal(observe("server", { id: 2, result: {} }).rpcDurationMs, 10);
  now = 20;
  assert.equal(observe("server", { id: 1, result: {} }).rpcDurationMs, 20);
  assert.deepEqual(observe("server", { id: 2, result: {} }), {});
});

test("exports only counts and allowlisted provider metadata, excluding queries, results, errors and secrets", () => {
  const observe = createRpcTimingObserver({ now: () => 1 });
  observe("client", {
    id: 3,
    method: "tools/call",
    params: { name: "web_search", arguments: { query: "private-query" } },
  });
  const metadata = observe("server", {
    id: 3,
    result: {
      structuredContent: {
        query: "private-query",
        meta: { cache: "miss" },
        results: [{ title: "private-title", url: "https://private.invalid" }],
        providerAttempts: [
          {
            provider: "marginalia",
            status: "empty",
            resultCount: 0,
            durationMs: 0,
            cachedEmpty: true,
            error: "private-token",
          },
        ],
      },
    },
  });
  assert.equal(metadata.resultCount, 1);
  assert.equal(metadata.searchCache, "miss");
  assert.equal(metadata.providerAttempts[0].cachedEmpty, true);
  assert.doesNotMatch(JSON.stringify(metadata), /private/);
});

test("does not treat tool failure or uncorrelated notifications as successful timing evidence", () => {
  const observe = createRpcTimingObserver();
  assert.deepEqual(observe("server", { method: "notifications/message", params: { data: "secret" } }), {});
  observe("client", { id: 4, method: "tools/call", params: { name: "web_search" } });
  const row = observe("server", { id: 4, result: { isError: true } });
  assert.equal(row.resultCount, undefined);
  assert.equal(typeof row.rpcDurationMs, "number");
});

test("preserves successful-tool phase metadata while dropping unallowlisted timing fields", () => {
  const observe = createRpcTimingObserver();
  observe("client", { id: 7, method: "tools/call", params: { name: "web_search" } });
  const result = observe("server", {
    id: 7,
    result: {
      isError: false,
      structuredContent: {
        results: [],
        providerAttempts: [
          {
            provider: "bing",
            status: "error",
            phaseTimings: { transportAttempts: 1, bodyMs: 12, urlValidationMs: 5, privateUrl: "secret" },
            error: "secret",
          },
        ],
      },
    },
  });
  assert.equal(result.resultCount, 0);
  assert.deepEqual(result.providerAttempts[0].phaseTimings, { transportAttempts: 1, bodyMs: 12, urlValidationMs: 5 });
  assert.doesNotMatch(JSON.stringify(result), /secret|privateUrl/);
});

for (const counter of [
  "emptyRetries",
  "validationTimeouts",
  "validationReuseHits",
  "extendedValidationReuseHits",
  "fallbackDnsStarts",
  "fallbackDnsUses",
  "ddgDnsDeferrals",
  "recoveryTripsAvoided",
])
  test(`retains integer ${counter} without exporting malformed counters`, () => {
    const run = (value) => {
      const observe = createRpcTimingObserver();
      observe("client", { id: 12, method: "tools/call", params: { name: "web_search" } });
      return observe("server", {
        id: 12,
        result: {
          structuredContent: {
            results: [],
            providerAttempts: [
              {
                provider: "bing",
                status: "empty",
                phaseTimings: { transportAttempts: 2, [counter]: value, privateUrl: "secret" },
              },
            ],
          },
        },
      }).providerAttempts[0].phaseTimings;
    };
    assert.deepEqual(run(1), { transportAttempts: 2, [counter]: 1 });
    assert.deepEqual(run(0.5), { transportAttempts: 2 });
    assert.deepEqual(run(-1), { transportAttempts: 2 });
    assert.deepEqual(run(Number.MAX_SAFE_INTEGER + 1), { transportAttempts: 2 });
    assert.doesNotMatch(JSON.stringify(run("secret")), /secret|private/);
  });
