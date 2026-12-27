import { afterEach, expect, it, vi } from "vitest";
import {
  createProviderTimings,
  withProviderTimings,
  measureProviderPhase,
  measureProviderPhaseSync,
  snapshotProviderTimings,
} from "../runtime/provider-timing.js";

afterEach(() => vi.useRealTimers());
it("keeps concurrent request scopes separate and captures failed phase durations", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const a = createProviderTimings(),
    b = createProviderTimings();
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const first = withProviderTimings(a, () => measureProviderPhase("bodyMs", () => wait(10)));
  const second = withProviderTimings(b, () =>
    measureProviderPhase("urlValidationMs", async () => {
      await wait(5);
      throw new Error("synthetic");
    }),
  ).catch(() => {});
  await vi.advanceTimersByTimeAsync(10);
  await Promise.all([first, second]);
  expect(snapshotProviderTimings(a)).toEqual({ transportAttempts: 0, bodyMs: 10 });
  expect(snapshotProviderTimings(b)).toEqual({ transportAttempts: 0, urlValidationMs: 5 });
});
it("records synchronous parsing failures and exports only finite allowlisted numeric fields", () => {
  const timing = createProviderTimings();
  expect(() =>
    withProviderTimings(timing, () =>
      measureProviderPhaseSync("parseMs", () => {
        throw new Error("synthetic");
      }),
    ),
  ).toThrow();
  Object.assign(timing, { privateQuery: "sensitive", bodyMs: Number.NaN });
  const snapshot = snapshotProviderTimings(timing);
  expect(snapshot.parseMs).toBeGreaterThanOrEqual(0);
  expect(snapshot).not.toHaveProperty("privateQuery");
  expect(snapshot).not.toHaveProperty("bodyMs");
});
