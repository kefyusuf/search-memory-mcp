import assert from "node:assert/strict";
import test from "node:test";
import { createRpcTimingObserver } from "./client-rpc-timing.mjs";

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
