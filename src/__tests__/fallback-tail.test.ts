import { afterEach, expect, it, vi } from "vitest";
import { searchDDG } from "../providers/duckduckgo.js";
import { searchBing } from "../providers/bing.js";
import { runProviderBaseline } from "../eval/provider-benchmark.js";
const transport = vi.hoisted(() => vi.fn());
vi.mock("../security/guarded-fetch.js", () => ({ guardedHttpFetch: transport }));
const empty = '<ol id="b_results"><li class="b_no">There are no results.</li></ol>';
const hit = [{ url: "https://example.org/", title: "fixture", snippet: "result", source: "fixture" }];
function useTransportTimers() {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const c = new AbortController();
    setTimeout(() => c.abort(new DOMException("timeout", "TimeoutError")), ms);
    return c.signal;
  });
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  transport.mockReset();
});
it.each(["duckduckgo", "bing"])("leaves time for recovery after slow %s", async (name) => {
  useTransportTimers();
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
  useTransportTimers();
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

it.each([
  ["headers", 0, 3100],
  ["body", 0, 3100],
  ["body", 1500, 2000],
] as const)("bounds Bing %s after %i ms and recovers", async (phase, prior, budget) => {
  useTransportTimers();
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const aborted = vi.fn();
  transport.mockImplementationOnce(async (_url: string, { signal }: RequestInit) => {
    signal!.addEventListener("abort", aborted, { once: true });
    if (phase === "headers") {
      return new Promise((_resolve, reject) => signal!.addEventListener("abort", () => reject(signal!.reason)));
    }
    await sleep(900);
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(empty));
          signal!.addEventListener("abort", () => controller.error(signal!.reason));
        },
      }),
    );
  });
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
          await sleep(1200);
          return hit;
        },
      },
    ],
    queries: [{ query: "fixture", locale: "en" }],
    mode: "fallback",
    repeats: 1,
    maxAttempts: 4,
    delayMs: 0,
  });
  await vi.advanceTimersByTimeAsync(20000);
  const report = await pending;
  expect(aborted).toHaveBeenCalledTimes(1);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(report.attempts[1]).toMatchObject({ provider: "bing", status: "error", durationMs: budget });
  expect(report.attempts[2]).toMatchObject({ provider: "marginalia", status: "ok" });
  expect(report.runs[0]).toMatchObject({ durationMs: prior + budget + 1200, resultCount: 1 });
  expect(report.runs[0]!.durationMs).toBeLessThan(5000);
});

it.each([
  ["last", 5500],
  ["cached", 5500],
  ["ready", 1900],
] as const)("preserves a Bing hit with %s recovery", async (state, ms) => {
  useTransportTimers();
  transport.mockImplementationOnce(async (_url: string, { signal }: RequestInit) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    signal!.throwIfAborted();
    return new Response(
      '<ol id="b_results"><li class="b_algo"><h2><a href="https://example.org/">Fixture</a></h2></li></ol>',
    );
  });
  const pending = runProviderBaseline({
    providers: [
      { name: "bing", execute: searchBing },
      ...(state === "last"
        ? []
        : [{ name: "marginalia", hasCachedEmpty: () => state === "cached", execute: async () => [] }]),
    ],
    queries: [{ query: "fixture", locale: "en" }],
    mode: "fallback",
    repeats: 1,
    maxAttempts: 4,
    delayMs: 0,
  });
  await vi.advanceTimersByTimeAsync(6000);
  expect((await pending).attempts[0]).toMatchObject({ provider: "bing", status: "ok", durationMs: ms });
});

it("honors caller cancellation before the first Bing allowance expires", async () => {
  useTransportTimers();
  const caller = new AbortController();
  const reason = new Error("cancelled by client");
  transport.mockImplementationOnce(
    (_url: string, { signal }: RequestInit) =>
      new Promise((_resolve, reject) => signal!.addEventListener("abort", () => reject(signal!.reason))),
  );
  const pending = searchBing(
    "fixture",
    { market: "en-US", acceptLanguage: "en-US" },
    caller.signal,
    true,
    performance.now() + 5000,
  );
  const rejected = expect(pending).rejects.toBe(reason);
  await vi.advanceTimersByTimeAsync(100);
  caller.abort(reason);
  await rejected;
  expect(transport).toHaveBeenCalledTimes(1);
});
