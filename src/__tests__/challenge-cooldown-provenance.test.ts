import { expect, it } from "vitest";
import { ProviderHealthTracker } from "../providers/health.js";

it("retains confirmed challenge provenance without extending its cooldown, clears it at expiry and preserves half-open gating", () => {
  let now = 0;
  const tracker = new ProviderHealthTracker({ now: () => now, baseBackoffMs: 100, random: () => 0.5 });
  tracker.recordChallenge("duckduckgo");
  now = 40;
  expect(tracker.isChallengeCoolingDown("duckduckgo")).toBe(true);
  tracker.recordChallenge("duckduckgo");
  expect(tracker.getSnapshot("duckduckgo").backoffRemainingMs).toBe(60);
  now = 100;
  expect(tracker.isChallengeCoolingDown("duckduckgo")).toBe(false);
  expect(tracker.getSnapshot("duckduckgo").state).toBe("half-open");
  expect(tracker.tryAcquire("duckduckgo")).toBe(true);
  expect(tracker.tryAcquire("duckduckgo")).toBe(false);
  tracker.recordChallenge("duckduckgo");
  expect(tracker.isChallengeCoolingDown("duckduckgo")).toBe(true);
  expect(tracker.getSnapshot("duckduckgo").backoffRemainingMs).toBe(200);
});

it("does not treat generic failures or Retry-After-only cooldowns as confirmed challenges", () => {
  const tracker = new ProviderHealthTracker({ now: () => 0 });
  for (let i = 0; i < 5; i++) tracker.record("duckduckgo", false);
  expect(tracker.isChallengeCoolingDown("duckduckgo")).toBe(false);
  tracker.recordChallenge("duckduckgo");
  expect(tracker.isChallengeCoolingDown("duckduckgo")).toBe(true);
  tracker.recordRateLimit("duckduckgo", 180000);
  expect(tracker.isChallengeCoolingDown("duckduckgo")).toBe(false);
  expect(tracker.getSnapshot("duckduckgo").backoffRemainingMs).toBe(180000);
});
