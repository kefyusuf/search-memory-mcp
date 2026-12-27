import { afterEach, expect, it, vi } from "vitest";
import { searchMarginalia } from "../providers/marginalia.js";
import { ProviderHealthTracker } from "../providers/health.js";
import { executeProviderSearch } from "../search/executor.js";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("../providers/shared.js", () => ({ fetchSearchHtml: fetchMock }));
const locale = { market: "en-US", acceptLanguage: "en-US" };
const results = [{ title: "Synthetic", url: "https://example.org/", snippet: "test", source: "test" }];
afterEach(() => {
  vi.useRealTimers();
  fetchMock.mockReset();
});

it("shares the deadline across the initial fetch, server wait and continuation", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  let calls = 0;
  fetchMock.mockImplementation(async (_provider, _url, _locale, options) => {
    calls++;
    if (calls === 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return '<h1>Wait A Moment</h1><main><span id="countdown" data-tr="1"></span><noscript><a href="/search?sst=synthetic">Continue</a></noscript></main>';
    }
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
    });
  });
  const outcome = expect(searchMarginalia("synthetic", locale)).rejects.toThrow("marginalia exceeded 2500 ms budget");
  await vi.advanceTimersByTimeAsync(1999);
  expect(calls).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(calls).toBe(2);
  await vi.advanceTimersByTimeAsync(500);
  await outcome;
  expect(vi.getTimerCount()).toBe(0);
});

it("retains aggregate participation for half-open recovery", async () => {
  let now = 0;
  const tracker = new ProviderHealthTracker({ now: () => now, baseBackoffMs: 100 });
  tracker.recordChallenge("duckduckgo");
  now = 100;
  const probe = vi.fn(async () => results);
  await executeProviderSearch({
    providers: [
      { name: "duckduckgo", execute: probe },
      { name: "healthy", execute: async () => results },
    ],
    query: "synthetic",
    locale,
    strategy: "aggregate",
    healthTracker: tracker,
  });
  expect(probe).toHaveBeenCalledOnce();
  expect(tracker.getSnapshot("duckduckgo").state).toBe("closed");
});

it("aborts Marginalia at a total deadline rather than starting a fresh timeout per hop", async () => {
  vi.useFakeTimers();
  let passedSignal: AbortSignal | undefined;
  fetchMock.mockImplementation(
    (_provider, _url, _locale, options) =>
      new Promise((_resolve, reject) => {
        passedSignal = options.signal;
        passedSignal?.addEventListener("abort", () => reject(passedSignal?.reason), { once: true });
      }),
  );
  const outcome = expect(searchMarginalia("synthetic", locale)).rejects.toThrow("marginalia exceeded 2500 ms budget");
  await vi.advanceTimersByTimeAsync(2500);
  await outcome;
  expect(passedSignal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("does not shorten a server wait to fit the remaining budget or dispatch its continuation", async () => {
  fetchMock.mockResolvedValue(
    '<h1>Wait A Moment</h1><main><span id="countdown" data-tr="4"></span><noscript><a href="/search?sst=synthetic">Continue</a></noscript></main>',
  );
  const sleep = vi.fn(async () => {});
  await expect(searchMarginalia("synthetic", locale, { sleep })).rejects.toThrow("marginalia exceeded 2500 ms budget");
  expect(sleep).not.toHaveBeenCalled();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("preserves caller cancellation and clears the provider deadline", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  fetchMock.mockImplementation(
    (_provider, _url, _locale, options) =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
      }),
  );
  const outcome = expect(searchMarginalia("synthetic", locale, controller.signal)).rejects.toThrow("cancelled");
  controller.abort();
  await outcome;
  expect(vi.getTimerCount()).toBe(0);
});

it.each([false, true])(
  "tries healthy fallback first, then recovers a deferred probe if needed (empty=%s)",
  async (empty) => {
    let now = 0;
    const tracker = new ProviderHealthTracker({ now: () => now, baseBackoffMs: 100 });
    tracker.recordChallenge("duckduckgo");
    now = 100;
    const calls: string[] = [];
    const returned = await executeProviderSearch({
      providers: [
        {
          name: "duckduckgo",
          execute: async () => {
            calls.push("probe");
            return results;
          },
        },
        {
          name: "healthy",
          execute: async () => {
            calls.push("healthy");
            return empty ? [] : results;
          },
        },
      ],
      query: "synthetic",
      locale,
      strategy: "fallback",
      healthTracker: tracker,
    });
    expect(returned).toEqual(results);
    expect(calls).toEqual(empty ? ["healthy", "probe"] : ["healthy"]);
    expect(tracker.getSnapshot("duckduckgo").state).toBe(empty ? "closed" : "half-open");
  },
);
