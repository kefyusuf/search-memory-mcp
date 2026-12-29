import { afterEach, expect, it, vi } from "vitest";
import { searchDDG } from "../providers/duckduckgo.js";
import { searchBing } from "../providers/bing.js";
import { runProviderBaseline } from "../eval/provider-benchmark.js";
const transport = vi.hoisted(() => vi.fn());
vi.mock("../security/guarded-fetch.js", () => ({ guardedHttpFetch: transport }));
const empty = '<ol id="b_results"><li class="b_no">There are no results.</li></ol>';
const hit = [{ url: "https://example.org/", title: "fixture", snippet: "result", source: "fixture" }];
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  transport.mockReset();
});
it.each(["duckduckgo", "bing"])("leaves time for recovery after slow %s", async (name) => {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const c = new AbortController();
    setTimeout(() => c.abort(new DOMException("timeout", "TimeoutError")), ms);
    return c.signal;
  });
  if (name === "bing") transport.mockResolvedValueOnce(new Response(empty));
  transport.mockImplementationOnce(
    (_url: string, init: RequestInit) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(new Response(empty)), 4500);
        init.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(init.signal?.reason);
          },
          { once: true },
        );
      }),
  );
  const pending = runProviderBaseline({
    providers: [
      { name, execute: name === "bing" ? searchBing : searchDDG },
      {
        name: name === "bing" ? "marginalia" : "bing",
        execute: async () => {
          await new Promise((resolve) => setTimeout(resolve, 1200));
          return hit;
        },
      },
    ],
    queries: [{ query: "fixture", locale: "en" }],
    mode: "fallback",
    repeats: 1,
    maxAttempts: 4,
    delayMs: 1500,
  });
  await vi.advanceTimersByTimeAsync(7000);
  const report = await pending;
  expect(report.runs[0]?.resultCount).toBe(1);
  expect(report.runs[0]?.durationMs).toBe(name === "bing" ? 4950 : 4200);
  expect(report.attempts[0]?.status).toBe("error");
  expect(transport).toHaveBeenCalledTimes(name === "bing" ? 2 : 1);
});

it("retains a slow Bing retry when Marginalia has a cached empty", async () => {
  vi.useFakeTimers();
  const positive =
    '<ol id="b_results"><li class="b_algo"><h2><a href="https://example.org/">Fixture</a></h2></li></ol>';
  transport
    .mockResolvedValueOnce(new Response(empty))
    .mockImplementationOnce(async (_url: string, init: RequestInit) => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      init.signal?.throwIfAborted();
      return new Response(positive);
    });
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const pending = runProviderBaseline({
    providers: [
      { name: "bing", execute: searchBing },
      { name: "marginalia", hasCachedEmpty: () => true, execute: async () => [] },
    ],
    queries: [{ query: "fixture", locale: "en" }],
    mode: "fallback",
    repeats: 1,
    maxAttempts: 4,
    delayMs: 1500,
  });
  await vi.advanceTimersByTimeAsync(3000);
  expect((await pending).runs[0]?.resultCount).toBe(1);
  expect(timeout).not.toHaveBeenCalledWith(1000);
});

it.each([
  [0, 1500, "bing", 2300],
  [1000, 1200, "bing", 3000],
  [2000, 1200, "none", 3400],
  [4500, 700, "bing", 6000],
] as const)("shares elapsed time after %i ms of prior work", async (prior, retryMs, source, total) => {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const c = new AbortController();
    setTimeout(() => c.abort(new DOMException("timed out", "TimeoutError")), ms);
    return c.signal;
  });
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  transport
    .mockImplementationOnce(async () => {
      await sleep(550);
      return new Response(empty);
    })
    .mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(
            () =>
              resolve(
                new Response(
                  '<ol id="b_results"><li class="b_algo"><h2><a href="https://example.org/">Fixture</a></h2></li></ol>',
                ),
              ),
            retryMs,
          );
          init.signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(init.signal?.reason);
            },
            { once: true },
          );
        }),
    );
  const pending = runProviderBaseline({
    providers: [
      {
        name: "prior",
        execute: async () => {
          await sleep(prior);
          return [];
        },
      },
      { name: "bing", execute: searchBing },
      {
        name: "marginalia",
        execute: async () => {
          await sleep(100);
          return [];
        },
      },
    ],
    queries: [{ query: "fixture", locale: "en" }],
    mode: "fallback",
    repeats: 1,
    maxAttempts: 5,
    delayMs: 0,
  });
  await vi.advanceTimersByTimeAsync(8000);
  const report = await pending;
  expect(report.attempts.find((a) => a.status === "ok")?.provider ?? "none").toBe(source);
  expect(report.runs[0]?.durationMs).toBe(total);
  expect(report.attempts.at(-1)?.provider).toBe(source === "none" ? "marginalia" : "bing");
});
