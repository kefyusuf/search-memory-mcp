import { afterEach, expect, it, vi } from "vitest";
import { ProviderHealthTracker } from "../providers/health.js";
import { executeProviderSearch } from "../search/executor.js";
import { ProviderWaitDeferred, type SearchProvider } from "../providers/base.js";
import { searchBing } from "../providers/bing.js";

const fetchHtml = vi.hoisted(() => vi.fn());
vi.mock("../providers/shared.js", () => ({ fetchSearchHtml: fetchHtml }));
afterEach(() => {
  vi.useRealTimers();
  fetchHtml.mockReset();
});

const locale = { market: "en-US", acceptLanguage: "en" };
const hit = [{ title: "fixture", url: "https://example.org/", snippet: "fixture", source: "marginalia" }];
const bingHit = '<ol id="b_results"><li class="b_algo"><h2><a href="https://bing.example/">Fixture</a></h2></li></ol>';

it("uses a non-sliding two-minute success window on the owning tracker only", () => {
  let now = 0;
  const tracker = new ProviderHealthTracker({ now: () => now });
  expect(tracker.hasRecentSuccess("marginalia")).toBe(false);
  tracker.record("marginalia", true);
  expect(new ProviderHealthTracker().hasRecentSuccess("marginalia")).toBe(false);
  expect(tracker.hasRecentSuccess("bing")).toBe(false);
  now = 119999;
  expect(tracker.hasRecentSuccess("marginalia")).toBe(true);
  now = 120000;
  expect(tracker.hasRecentSuccess("marginalia")).toBe(false);
  tracker.record("marginalia", true);
  tracker.record("marginalia", false);
  expect(tracker.hasRecentSuccess("marginalia")).toBe(false);
});

it.each(["challenge", "rate limit"])("requires a successful probe after a %s", (cause) => {
  let now = 0;
  const tracker = new ProviderHealthTracker({ now: () => now, baseBackoffMs: 1000 });
  tracker.record("marginalia", true);
  if (cause === "challenge") tracker.recordChallenge("marginalia");
  else tracker.recordRateLimit("marginalia", 1000);
  expect(tracker.hasRecentSuccess("marginalia")).toBe(false);
  now = 1000;
  expect(tracker.hasRecentSuccess("marginalia")).toBe(false);
  expect(tracker.tryAcquire("marginalia")).toBe(true);
  tracker.record("marginalia", true);
  expect(tracker.hasRecentSuccess("marginalia")).toBe(true);
});

it("clears the hint on a live empty without penalizing health, but ignores cached misses and caller aborts", async () => {
  const healthTracker = new ProviderHealthTracker();
  const run = (provider: Omit<SearchProvider, "name">, signal?: AbortSignal) =>
    executeProviderSearch({
      providers: [{ name: "marginalia", ...provider }],
      query: "fixture",
      locale,
      healthTracker,
      strategy: "fallback",
      ...(signal ? { signal } : {}),
    });
  await run({ execute: async () => hit });
  expect(healthTracker.hasRecentSuccess("marginalia")).toBe(true);
  await run({ execute: async () => [], hasCachedEmpty: () => true });
  expect(healthTracker.hasRecentSuccess("marginalia")).toBe(true);
  const controller = new AbortController();
  await expect(
    run(
      {
        execute: async () => {
          controller.abort();
          return [];
        },
      },
      controller.signal,
    ),
  ).rejects.toMatchObject({ code: "cancelled" });
  expect(healthTracker.hasRecentSuccess("marginalia")).toBe(true);
  await run({ execute: async () => [] });
  expect(healthTracker.hasRecentSuccess("marginalia")).toBe(false);
  expect(healthTracker.getSnapshot("marginalia")).toMatchObject({
    recentSuccesses: 1,
    recentFailures: 0,
    state: "closed",
  });
});

it.each([
  ["unknown", 3100, 2000],
  ["recent", 2800, 2000],
  ["failed", 3100, 2000],
  ["cached", 15000, 15000],
  ["open", 15000, 15000],
  ["half-open", 15000, 15000],
  ["continuation", 15000, 15000],
] as const)("retains the retry and eligibility rules for a %s peer", async (state, first, retry) => {
  vi.useFakeTimers();
  const tracker = new ProviderHealthTracker({ baseBackoffMs: 1000 });
  if (state !== "unknown") tracker.record("marginalia", true);
  if (state === "failed") tracker.record("marginalia", false);
  if (state === "open" || state === "half-open") tracker.recordChallenge("marginalia");
  if (state === "half-open") vi.advanceTimersByTime(1000);
  const bing = { name: "bing", execute: searchBing };
  const peer: SearchProvider = {
    name: "marginalia",
    hasCachedEmpty: () => state === "cached",
    execute: async () => hit,
    executeWithDeferredWait: async () => {
      throw new ProviderWaitDeferred(1000, async () => hit);
    },
  };
  fetchHtml
    .mockResolvedValueOnce('<ol id="b_results"><li class="b_no">There are no results.</li></ol>')
    .mockResolvedValueOnce(bingHit);
  const pending = executeProviderSearch({
    providers: state === "continuation" ? [peer, bing] : [bing, peer],
    query: "fixture",
    locale,
    healthTracker: tracker,
    strategy: "fallback",
  });
  await vi.advanceTimersByTimeAsync(250);
  expect(await pending).toMatchObject([{ source: "bing" }]);
  expect(fetchHtml.mock.calls.map((args) => args[3].timeoutMs)).toEqual([first, retry]);
});

it.each([3200, 5100])("does not shorten Bing when a handoff cannot beat the target after %i ms", async (ms) => {
  vi.useFakeTimers();
  const healthTracker = new ProviderHealthTracker();
  healthTracker.record("marginalia", true);
  fetchHtml.mockResolvedValueOnce(bingHit);
  const pending = executeProviderSearch({
    providers: [
      {
        name: "prior",
        execute: async () => {
          await new Promise((resolve) => setTimeout(resolve, ms));
          return [];
        },
      },
      { name: "bing", execute: searchBing },
      { name: "marginalia", execute: async () => [] },
    ],
    query: "fixture",
    locale,
    healthTracker,
    strategy: "fallback",
  });
  await vi.advanceTimersByTimeAsync(ms);
  await pending;
  expect(fetchHtml.mock.calls[0]?.[3].timeoutMs).toBe(2000);
});
