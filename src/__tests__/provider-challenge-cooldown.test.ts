import { describe, expect, it, vi } from "vitest";
import { ProviderChallengeError, type SearchProvider } from "../providers/base.js";
import { ProviderHealthTracker } from "../providers/health.js";
import { executeProviderSearch, type ProviderAttempt } from "../search/executor.js";
import { assertHtmlSearchOutcome } from "../providers/html-outcome.js";

const locale = { market: "en-US", acceptLanguage: "en-US" };
const result = [{ title: "synthetic", url: "https://example.org", snippet: "test", source: "healthy" }];
const invoke = (
  providers: SearchProvider[],
  healthTracker: ProviderHealthTracker,
  attempts: ProviderAttempt[],
  signal?: AbortSignal,
) =>
  executeProviderSearch({
    providers,
    healthTracker,
    query: "synthetic",
    locale,
    strategy: "fallback",
    onAttempt: (row) => attempts.push(row),
    signal,
  });

describe("confirmed challenge admission control", () => {
  it("types structural challenges and immediately skips repeated blocked calls while fallback stays available", async () => {
    const challenge = '<form id="challenge-form" action="/anomaly.js">Synthetic verification</form>';
    expect(() => assertHtmlSearchOutcome("duckduckgo", challenge, 0)).toThrow(ProviderChallengeError);
    const blocked = vi.fn<SearchProvider["execute"]>(async () => {
      assertHtmlSearchOutcome("duckduckgo", challenge, 0);
      return [];
    });
    const healthy = vi.fn<SearchProvider["execute"]>(async () => result);
    const tracker = new ProviderHealthTracker({ random: () => 0.5 });
    const attempts: ProviderAttempt[] = [];
    for (let i = 0; i < 3; i++)
      expect(
        await invoke(
          [
            { name: "duckduckgo", execute: blocked },
            { name: "healthy", execute: healthy },
          ],
          tracker,
          attempts,
        ),
      ).toEqual(result);
    expect(blocked).toHaveBeenCalledTimes(1);
    expect(healthy).toHaveBeenCalledTimes(3);
    expect(attempts.filter((row) => row.provider === "duckduckgo").map((row) => row.status)).toEqual([
      "error",
      "backoff",
      "backoff",
    ]);
    expect(tracker.getSnapshot("duckduckgo")).toMatchObject({ state: "open", recentAttempts: 1, recentFailures: 1 });
  });

  it("reuses the base cooldown, single half-open probe, bounded exponential retry and successful recovery", () => {
    let now = 0;
    const tracker = new ProviderHealthTracker({
      now: () => now,
      random: () => 0.5,
      baseBackoffMs: 100,
      maxBackoffMs: 250,
    });
    tracker.recordChallenge("blocked");
    expect(tracker.getSnapshot("blocked").backoffRemainingMs).toBe(100);
    expect(tracker.tryAcquire("blocked")).toBe(false);
    now = 100;
    expect(tracker.tryAcquire("blocked")).toBe(true);
    expect(tracker.tryAcquire("blocked")).toBe(false);
    tracker.recordChallenge("blocked");
    expect(tracker.getSnapshot("blocked").backoffRemainingMs).toBe(200);
    now = 300;
    expect(tracker.tryAcquire("blocked")).toBe(true);
    tracker.recordChallenge("blocked");
    expect(tracker.getSnapshot("blocked").backoffRemainingMs).toBe(250);
    now = 550;
    expect(tracker.tryAcquire("blocked")).toBe(true);
    tracker.record("blocked", true);
    expect(tracker.getSnapshot("blocked")).toMatchObject({
      state: "closed",
      recentAttempts: 1,
      recentSuccesses: 1,
      backoffRemainingMs: 0,
    });
  });

  it("does not extend an open cooldown for late concurrent challenge responses", () => {
    let now = 0;
    const tracker = new ProviderHealthTracker({ now: () => now, baseBackoffMs: 100 });
    tracker.recordChallenge("blocked");
    now = 40;
    tracker.recordChallenge("blocked");
    expect(tracker.getSnapshot("blocked")).toMatchObject({ recentFailures: 2, backoffRemainingMs: 60 });
  });

  it("does not turn ordinary empty/error results or cancellation into an immediate challenge cooldown", async () => {
    const tracker = new ProviderHealthTracker();
    const attempts: ProviderAttempt[] = [];
    await invoke([{ name: "empty", execute: async () => [] }], tracker, attempts);
    await invoke(
      [
        {
          name: "ordinary",
          execute: async () => {
            throw new Error("ordinary failure");
          },
        },
      ],
      tracker,
      attempts,
    );
    expect(tracker.getSnapshot("empty")).toMatchObject({ state: "closed", recentFailures: 0 });
    expect(tracker.getSnapshot("ordinary")).toMatchObject({ state: "closed", recentFailures: 1 });
    const controller = new AbortController();
    await expect(
      invoke(
        [
          {
            name: "cancelled",
            execute: async () => {
              controller.abort();
              throw new ProviderChallengeError("cancelled");
            },
          },
        ],
        tracker,
        attempts,
        controller.signal,
      ),
    ).rejects.toThrow("cancelled");
    expect(tracker.getSnapshot("cancelled")).toMatchObject({ state: "closed", recentAttempts: 0 });
    let now = 0;
    const probing = new ProviderHealthTracker({ now: () => now, baseBackoffMs: 100 });
    probing.recordChallenge("probe");
    now = 100;
    const stopped = new AbortController();
    await expect(
      invoke(
        [
          {
            name: "probe",
            execute: async () => {
              stopped.abort();
              throw new ProviderChallengeError("probe");
            },
          },
        ],
        probing,
        [],
        stopped.signal,
      ),
    ).rejects.toThrow("cancelled");
    expect(probing.getSnapshot("probe")).toMatchObject({
      state: "half-open",
      available: true,
      recentAttempts: 1,
      recentFailures: 1,
    });
    expect(probing.tryAcquire("probe")).toBe(true);
  });
});
