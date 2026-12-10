import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderHealthTracker } from "../providers/health.js";
import { executeProviderSearch } from "../search/executor.js";

describe("ProviderHealthTracker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-15T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("triggers backoff after 5 consecutive failures", () => {
    const tracker = new ProviderHealthTracker();

    for (let i = 0; i < 5; i++) {
      tracker.record("duckduckgo", false);
    }

    expect(tracker.isAvailable("duckduckgo")).toBe(false);
    expect(tracker.getSnapshot("duckduckgo")).toMatchObject({
      available: false,
      recentAttempts: 5,
      recentSuccesses: 0,
      recentFailures: 5,
      successRate: 0,
      backoffRemainingMs: 2 * 60 * 1000,
    });
  });

  it("does not trigger backoff with 3 successes out of 5", () => {
    const tracker = new ProviderHealthTracker();

    [true, false, true, false, true].forEach((success) => {
      tracker.record("bing", success);
    });

    expect(tracker.isAvailable("bing")).toBe(true);
  });

  it("triggers backoff with 2 successes out of 5", () => {
    const tracker = new ProviderHealthTracker();

    [true, false, true, false, false].forEach((success) => {
      tracker.record("brave", success);
    });

    expect(tracker.isAvailable("brave")).toBe(false);
  });

  it("becomes available again after backoff expires", () => {
    const tracker = new ProviderHealthTracker();

    for (let i = 0; i < 5; i++) {
      tracker.record("google", false);
    }

    expect(tracker.isAvailable("google")).toBe(false);

    vi.advanceTimersByTime(2 * 60 * 1000 + 1);

    expect(tracker.isAvailable("google")).toBe(true);
    expect(tracker.backoffUntil.has("google")).toBe(false);
    expect(tracker.getSnapshot("google").state).toBe("half-open");
  });

  it("closes the circuit and clears failure history on a successful half-open probe", () => {
    const tracker = new ProviderHealthTracker();

    for (let i = 0; i < 5; i++) {
      tracker.record("duckduckgo", false);
    }
    expect(tracker.getSnapshot("duckduckgo").state).toBe("open");

    vi.advanceTimersByTime(2 * 60 * 1000 + 1);
    expect(tracker.tryAcquire("duckduckgo")).toBe(true);
    // Single-probe half-open gate: concurrent requests wait while the probe is in flight.
    expect(tracker.isAvailable("duckduckgo")).toBe(false);
    expect(tracker.tryAcquire("duckduckgo")).toBe(false);

    // Probe succeeds: must NOT re-trigger backoff due to stale [F,F,F,F,T] window.
    tracker.record("duckduckgo", true);

    expect(tracker.isAvailable("duckduckgo")).toBe(true);
    expect(tracker.backoffUntil.has("duckduckgo")).toBe(false);
    expect(tracker.getSnapshot("duckduckgo")).toMatchObject({
      state: "closed",
      available: true,
      recentAttempts: 1,
      recentSuccesses: 1,
      recentFailures: 0,
      successRate: 1,
      backoffRemainingMs: 0,
    });
  });

  it("applies exponential backoff with jitter on failed half-open probes", () => {
    // random() = 0.5 yields neutral jitter (1.0x); random() = 1.0 yields +20% jitter.
    const trackerNeutral = new ProviderHealthTracker({ random: () => 0.5 });
    const trackerJittered = new ProviderHealthTracker({ random: () => 1 });

    for (const tracker of [trackerNeutral, trackerJittered]) {
      for (let i = 0; i < 5; i++) {
        tracker.record("bing", false);
      }
    }

    // Initial trip is 2m; advance once past it into half-open and fail both probes.
    vi.advanceTimersByTime(2 * 60 * 1000 + 1);
    for (const tracker of [trackerNeutral, trackerJittered]) {
      expect(tracker.tryAcquire("bing")).toBe(true);
      tracker.record("bing", false);
    }

    const neutralDelay = trackerNeutral.getSnapshot("bing").backoffRemainingMs;
    const jitteredDelay = trackerJittered.getSnapshot("bing").backoffRemainingMs;

    expect(neutralDelay).toBe(4 * 60 * 1000);
    expect(jitteredDelay).toBeGreaterThan(neutralDelay);
    expect(jitteredDelay).toBeLessThanOrEqual(Math.round(4 * 60 * 1000 * 1.2));

    // A second failed half-open probe doubles again (8m neutral).
    vi.advanceTimersByTime(neutralDelay + 1);
    expect(trackerNeutral.tryAcquire("bing")).toBe(true);
    trackerNeutral.record("bing", false);
    expect(trackerNeutral.getSnapshot("bing").backoffRemainingMs).toBe(8 * 60 * 1000);
  });

  it("uses monotonic time so wall-clock jumps do not shorten or extend backoff", () => {
    let monoMs = 10_000;
    const tracker = new ProviderHealthTracker({ now: () => monoMs });

    for (let i = 0; i < 5; i++) {
      tracker.record("brave", false);
    }

    // Jump wall clock forward 10 minutes without advancing monotonic clock.
    vi.setSystemTime(new Date("2026-06-15T12:10:00.000Z"));
    expect(tracker.isAvailable("brave")).toBe(false);

    // Advance monotonic clock past 2m backoff.
    monoMs += 2 * 60 * 1000 + 1;
    expect(tracker.isAvailable("brave")).toBe(true);
  });

  it("does not count valid 0-result responses as hard provider failures in executor", async () => {
    const tracker = new ProviderHealthTracker();
    const emptyProvider = { name: "duckduckgo", execute: vi.fn(async () => []) };

    for (let i = 0; i < 6; i++) {
      await executeProviderSearch({
        providers: [emptyProvider],
        query: `obscure niche query ${i}`,
        locale: { acceptLanguage: "en-US,en;q=0.9", market: "en-US" },
        strategy: "fallback",
        healthTracker: tracker,
      });
    }

    expect(tracker.isAvailable("duckduckgo")).toBe(true);
    expect(tracker.getSnapshot("duckduckgo")).toMatchObject({
      state: "closed",
      recentFailures: 0,
    });
    expect(emptyProvider.execute).toHaveBeenCalledTimes(6);
  });
});
