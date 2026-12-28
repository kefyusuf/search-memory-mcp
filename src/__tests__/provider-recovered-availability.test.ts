import { afterEach, expect, it, vi } from "vitest";
import { ProviderHealthTracker } from "../providers/health.js";
import { ProviderChallengeError } from "../providers/base.js";
import { runProviderBaseline } from "../eval/provider-benchmark.js";
import { createProviderTimings, withProviderTimings, snapshotProviderTimings } from "../runtime/provider-timing.js";

afterEach(() => vi.useRealTimers());

it("does not open a closed circuit on a fresh success but retains failures for the next failed request", () => {
  const tracker = new ProviderHealthTracker();
  for (let i = 0; i < 4; i++) tracker.record("bing", false);
  const timing = createProviderTimings();
  withProviderTimings(timing, () => tracker.record("bing", true));
  expect(snapshotProviderTimings(timing)).toMatchObject({ recoveryTripsAvoided: 1 });
  expect(tracker.getSnapshot("bing")).toMatchObject({
    state: "closed",
    available: true,
    recentFailures: 4,
    recentSuccesses: 1,
  });
  tracker.record("bing", false);
  expect(tracker.getSnapshot("bing")).toMatchObject({ state: "open", available: false, recentFailures: 4 });
});

it.each(["challenge", "retry-after"])("does not clear an open %s cooldown on a late success", (kind) => {
  let now = 0;
  const tracker = new ProviderHealthTracker({ now: () => now });
  if (kind === "challenge") tracker.recordChallenge("bing");
  else tracker.recordRateLimit("bing", 180000);
  now = 20000;
  const before = tracker.getSnapshot("bing");
  tracker.record("bing", true);
  expect(tracker.getSnapshot("bing")).toMatchObject({
    state: "open",
    available: false,
    backoffRemainingMs: before.backoffRemainingMs,
  });
});

it("keeps the recovered Bing path available across 25 searches while alternatives retain cooldowns", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  let calls = 0;
  const pending = runProviderBaseline({
    providers: [
      {
        name: "duckduckgo",
        execute: async () => {
          throw new ProviderChallengeError("duckduckgo");
        },
      },
      {
        name: "marginalia",
        execute: async () => {
          throw new ProviderChallengeError("marginalia");
        },
      },
      {
        name: "bing",
        execute: async () => {
          if (++calls <= 4) throw new Error("controlled transport failure");
          return [{ title: "fixture", url: "https://public.example/", snippet: "fixture", source: "bing" }];
        },
      },
    ],
    queries: Array.from({ length: 10 }, () => ({ query: "fixture", locale: "en" })),
    mode: "fallback",
    repeats: 3,
    maxAttempts: 100,
    delayMs: 1500,
  });
  await vi.advanceTimersByTimeAsync(100000);
  const report = await pending;
  expect(report.sli.resultfulRuns).toBe(26);
  expect(report.attempts.filter((a) => a.phaseTimings?.recoveryTripsAvoided === 1)).toHaveLength(2);
  expect(calls).toBe(30);
  expect(report.attempts.filter((a) => a.provider === "bing" && a.status === "backoff")).toHaveLength(0);
  expect(report.attempts.filter((a) => a.provider === "duckduckgo" && a.status === "error")).toHaveLength(1);
  expect(report.attempts.filter((a) => a.provider === "marginalia" && a.status === "error")).toHaveLength(1);
});

it("does not count a half-open recovery probe as a closed-circuit trip avoided", () => {
  let now = 0;
  const tracker = new ProviderHealthTracker({ now: () => now });
  for (let i = 0; i < 5; i++) tracker.record("bing", false);
  now = 120001;
  expect(tracker.tryAcquire("bing")).toBe(true);
  const timing = createProviderTimings();
  withProviderTimings(timing, () => tracker.record("bing", true));
  expect(snapshotProviderTimings(timing)).not.toHaveProperty("recoveryTripsAvoided");
});
