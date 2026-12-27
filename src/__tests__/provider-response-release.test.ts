import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fetchProvider, fetchSearchHtml } from "../providers/shared.js";
import { ProviderRateLimitError } from "../security/politeness.js";
import { ProviderHealthTracker } from "../providers/health.js";
import { executeProviderSearch, type ProviderAttempt } from "../search/executor.js";
import { runProviderBaseline } from "../eval/provider-benchmark.js";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("../security/guarded-fetch.js", () => ({ guardedHttpFetch: fetchMock }));
const locale = { market: "en-US", acceptLanguage: "en-US" };
function response(status: number, headers: Record<string, string> = {}, cancel = vi.fn(async () => {})) {
  const body = new ReadableStream<Uint8Array>({ cancel });
  return { response: new Response(body, { status, headers }), cancel };
}
beforeEach(() => fetchMock.mockReset());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each([403, 429, 500, 503])("cancels discarded HTML HTTP %i before reporting the original error", async (status) => {
  const r = response(status);
  fetchMock.mockResolvedValue(r.response);
  await expect(fetchSearchHtml("bing", "https://www.bing.com/search?q=synthetic", locale)).rejects.toThrow(
    `bing returned HTTP ${status}`,
  );
  expect(r.cancel).toHaveBeenCalledTimes(1);
});

it.each([429, 503])("honors valid Retry-After on HTTP %i through the existing typed cooldown", async (status) => {
  const r = response(status, { "retry-after": "30" });
  fetchMock.mockResolvedValue(r.response);
  const error = await fetchSearchHtml("bing", "https://www.bing.com/", locale).catch((e) => e);
  expect(error).toBeInstanceOf(ProviderRateLimitError);
  expect(error.retryAfterMs).toBe(30000);
  expect(r.cancel).toHaveBeenCalledOnce();
});

it("supports HTTP-date Retry-After without inventing cooldowns for absent/invalid headers or other statuses", async () => {
  const now = Date.parse("2026-12-27T00:00:00Z");
  vi.spyOn(Date, "now").mockReturnValue(now);
  fetchMock.mockResolvedValueOnce(response(503, { "retry-after": new Date(now + 5000).toUTCString() }).response);
  expect(await fetchSearchHtml("bing", "https://www.bing.com/", locale).catch((e) => e)).toMatchObject({
    retryAfterMs: 5000,
  });
  for (const [status, header] of [
    [429, "invalid"],
    [503, ""],
    [500, "30"],
  ] as const) {
    fetchMock.mockResolvedValueOnce(response(status, { "retry-after": header }).response);
    expect(await fetchSearchHtml("bing", "https://www.bing.com/", locale).catch((e) => e)).not.toBeInstanceOf(
      ProviderRateLimitError,
    );
  }
});

it.each(["reject", "pending"])("does not mask errors or stall fallback when body cancellation is %s", async (mode) => {
  const cancel = vi.fn(() =>
    mode === "reject" ? Promise.reject(new Error("synthetic cleanup failure")) : new Promise<void>(() => {}),
  );
  fetchMock.mockResolvedValue(response(403, {}, cancel).response);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      fetchSearchHtml("bing", "https://www.bing.com/", locale).catch((e) => e.message),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve("stalled"), 100);
      }),
    ]);
    expect(result).toBe("bing returned HTTP 403");
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    clearTimeout(timer);
  }
});

it.each([undefined, "https://other.example/", "http://www.bing.com/", "http://["])(
  "cancels a rejected redirect without dispatching its target: %s",
  async (location) => {
    const r = response(302, location ? { location } : {});
    fetchMock.mockResolvedValue(r.response);
    await expect(fetchProvider("https://www.bing.com/")).rejects.toThrow();
    expect(r.cancel).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
  },
);

it("cancels every redirect including the terminal hop at the existing limit", async () => {
  const cancellations: ReturnType<typeof vi.fn>[] = [];
  fetchMock.mockImplementation(async () => {
    const r = response(302, { location: "/again" });
    cancellations.push(r.cancel);
    return r.response;
  });
  await expect(fetchProvider("https://www.bing.com/")).rejects.toThrow("provider redirect limit exceeded");
  expect(cancellations).toHaveLength(4);
  for (const cancel of cancellations) expect(cancel).toHaveBeenCalledOnce();
});

it("transfers successful response ownership and discards a response arriving after caller cancellation", async () => {
  const r = response(200);
  fetchMock.mockResolvedValueOnce(r.response);
  expect(await fetchProvider("https://www.bing.com/")).toBe(r.response);
  expect(r.cancel).not.toHaveBeenCalled();
  await r.response.body?.cancel();
  const controller = new AbortController(),
    aborted = response(200);
  fetchMock.mockImplementationOnce(async () => {
    controller.abort();
    return aborted.response;
  });
  await expect(fetchProvider("https://www.bing.com/", { signal: controller.signal })).rejects.toThrow("cancelled");
  expect(aborted.cancel).toHaveBeenCalledOnce();
});

it("requests stream cancellation before the next provider and suppresses repeated rate-limited dispatch", async () => {
  const r = response(429, { "retry-after": "30" });
  fetchMock.mockResolvedValue(r.response);
  const tracker = new ProviderHealthTracker(),
    attempts: ProviderAttempt[] = [];
  const results = [{ title: "Synthetic", url: "https://example.org/", snippet: "test", source: "healthy" }];
  const healthy = vi.fn(async () => {
    expect(r.cancel).toHaveBeenCalledOnce();
    return results;
  });
  for (let i = 0; i < 2; i++)
    expect(
      await executeProviderSearch({
        providers: [
          {
            name: "bing",
            execute: async (q, l, s) => {
              await fetchSearchHtml("bing", "https://www.bing.com/", l, { signal: s });
              return [];
            },
          },
          { name: "healthy", execute: healthy },
        ],
        query: "synthetic",
        locale,
        strategy: "fallback",
        healthTracker: tracker,
        onAttempt: (a) => attempts.push(a),
      }),
    ).toEqual(results);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(healthy).toHaveBeenCalledTimes(2);
  expect(attempts.filter((x) => x.provider === "bing").map((x) => x.status)).toEqual(["error", "backoff"]);
});

it("isolates cooldown savings from pacing and result coverage with a paired deterministic control", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const results = [{ title: "Synthetic", url: "https://example.org/", snippet: "test", source: "bing" }];
  fetchMock.mockImplementation(async () => {
    await sleep(2000);
    return response(503, { "retry-after": "30" }).response;
  });
  const run = (preserveSignal: boolean) =>
    runProviderBaseline({
      providers: [
        {
          name: "marginalia",
          execute: async (_q, l, s) => {
            try {
              await fetchSearchHtml("marginalia", "https://marginalia-search.com/", l, { signal: s });
              return [];
            } catch (error) {
              if (preserveSignal) throw error;
              throw new Error((error as Error).message);
            }
          },
        },
        {
          name: "bing",
          execute: async () => {
            await sleep(1000);
            return results;
          },
        },
      ],
      queries: [{ query: "one" }, { query: "two" }, { query: "three" }],
      repeats: 1,
      mode: "fallback",
      delayMs: 1500,
      maxAttempts: 6,
    });
  const treated = run(true);
  await vi.advanceTimersByTimeAsync(20000);
  const observed = await treated;
  expect(observed.runs.map((x) => x.durationMs)).toEqual([4500, 2500, 2500]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fetchMock.mockClear();
  const control = run(false);
  await vi.advanceTimersByTimeAsync(20000);
  const oldSignal = await control;
  expect(oldSignal.runs.map((x) => x.durationMs)).toEqual([4500, 6000, 6000]);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(observed.sli.resultfulRuns).toBe(3);
  expect(oldSignal.sli.resultfulRuns).toBe(3);
});
