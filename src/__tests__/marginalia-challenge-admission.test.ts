import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { searchMarginalia } from "../providers/marginalia.js";
import { ProviderChallengeError } from "../providers/base.js";
import { ProviderHealthTracker } from "../providers/health.js";
import { executeProviderSearch, type ProviderAttempt } from "../search/executor.js";
import { runProviderBaseline } from "../eval/provider-benchmark.js";
const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("../security/guarded-fetch.js", () => ({ guardedHttpFetch: fetchMock }));
const wait = readFileSync(new URL("./fixtures/marginalia-wait.html", import.meta.url), "utf8");
const locale = { market: "en-US", acceptLanguage: "en-US" };
beforeEach(() => fetchMock.mockReset());
afterEach(() => vi.restoreAllMocks());
const marginalia = {
  name: "marginalia",
  execute: (q: string, l: typeof locale, s?: AbortSignal) =>
    searchMarginalia(q, l, { sleep: async () => {}, ...(s ? { signal: s } : {}) }),
};

it("types the second wait page as a challenge, preserving the diagnostic and one permitted continuation", async () => {
  fetchMock.mockImplementation(async () => new Response(wait));
  const error = await marginalia.execute("synthetic", locale).catch((e) => e);
  expect(error).toBeInstanceOf(ProviderChallengeError);
  expect(error.message).toBe("marginalia served a bot-check page");
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
it("skips repeated blocked calls, permits recovery on demand and categorizes benchmark challenge evidence", async () => {
  let now = 0;
  const tracker = new ProviderHealthTracker({ now: () => now, baseBackoffMs: 100, random: () => 0.5 }),
    attempts: ProviderAttempt[] = [];
  const result = [{ title: "Synthetic", url: "https://example.org/", snippet: "test", source: "healthy" }];
  const healthy = vi.fn(async () => result);
  fetchMock.mockImplementation(async () => new Response(wait));
  const invoke = () =>
    executeProviderSearch({
      providers: [marginalia, { name: "healthy", execute: healthy }],
      query: "synthetic",
      locale,
      strategy: "fallback",
      healthTracker: tracker,
      onAttempt: (a) => attempts.push(a),
    });
  await invoke();
  await invoke();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(attempts.filter((x) => x.provider === "marginalia").map((x) => x.status)).toEqual(["error", "backoff"]);
  now = 100;
  healthy.mockResolvedValueOnce([]);
  fetchMock.mockResolvedValueOnce(new Response('<main><h2><a href="https://example.org/">Recovered</a></h2></main>'));
  expect(await invoke()).toHaveLength(1);
  expect(tracker.getSnapshot("marginalia").state).toBe("closed");
  const report = await runProviderBaseline({
    providers: [marginalia],
    queries: [{ query: "synthetic" }],
    mode: "fallback",
    repeats: 1,
    maxAttempts: 1,
    delayMs: 0,
  });
  expect(report.attempts[0]?.error).toBe("challenge");
});
it("retains caller cancellation instead of recording a challenge", async () => {
  const controller = new AbortController();
  fetchMock.mockResolvedValue(new Response(wait));
  await expect(
    searchMarginalia("synthetic", locale, {
      signal: controller.signal,
      sleep: async () => {
        controller.abort();
      },
    }),
  ).rejects.toThrow("cancelled");
  expect(fetchMock).toHaveBeenCalledOnce();
});
