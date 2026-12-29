import { promises as dns } from "node:dns";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fetchSearchHtml } from "../providers/shared.js";
import { closeGuardedHttpAgents } from "../security/guarded-fetch.js";
import { createProviderTimings, withProviderTimings, snapshotProviderTimings } from "../runtime/provider-timing.js";
import { withProviderRequestBudget } from "../providers/request-budget.js";
import { runProviderBaseline } from "../eval/provider-benchmark.js";

const transport = vi.hoisted(() => vi.fn());
vi.mock("undici", async (original) => ({ ...(await original<typeof import("undici")>()), fetch: transport }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.spyOn(dns, "resolve4").mockResolvedValue(["93.184.216.34"] as never);
  vi.spyOn(dns, "resolve6").mockResolvedValue([] as never);
  transport.mockReset().mockImplementation(async () => new Response("fixture"));
});
afterEach(async () => {
  await closeGuardedHttpAgents();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each(["duckduckgo", "marginalia"])(
  "bounds %s prevalidation without dispatch or late cache admission",
  async (provider) => {
    let complete!: (value: string[]) => void;
    vi.mocked(dns.resolve4).mockImplementationOnce(
      () =>
        new Promise<string[]>((resolve) => {
          complete = resolve;
        }) as never,
    );
    const url = `https://${provider}.timeout.example/search`;
    const timing = createProviderTimings();
    const outcome = withProviderTimings(timing, () => fetchSearchHtml(provider, url, { acceptLanguage: "en" })).catch(
      (e) => e,
    );
    await vi.advanceTimersByTimeAsync(999);
    expect(transport).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toMatchObject({ name: "ProviderValidationTimeoutError" });
    expect(performance.now()).toBe(1000);
    expect(snapshotProviderTimings(timing)).toMatchObject({ validationTimeouts: 1, urlValidationMs: 1000 });
    complete(["93.184.216.34"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(transport).not.toHaveBeenCalled();
    expect(await fetchSearchHtml(provider, url, { acceptLanguage: "en" })).toBe("fixture");
    expect(dns.resolve4).toHaveBeenCalledTimes(2);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(snapshotProviderTimings(timing)).toMatchObject({ validationTimeouts: 1 });
  },
);

it("retains exact timeout evidence despite opaque benchmark errors", async () => {
  vi.mocked(dns.resolve4).mockImplementationOnce(() => new Promise(() => {}) as never);
  const timing = createProviderTimings();
  const outcome = withProviderTimings(timing, () =>
    withProviderRequestBudget(1, async () => {
      await expect(
        fetchSearchHtml("marginalia", "https://opaque.timeout.example/", { acceptLanguage: "en" }),
      ).rejects.toThrow("benchmark-network-error");
    }),
  );
  await vi.advanceTimersByTimeAsync(1000);
  await outcome;
  expect(snapshotProviderTimings(timing)).toMatchObject({ validationTimeouts: 1 });
});

it("propagates timeout evidence through the fallback benchmark with a successful peer", async () => {
  vi.mocked(dns.resolve4).mockImplementationOnce(() => new Promise(() => {}) as never);
  const pending = withProviderRequestBudget(2, () =>
    runProviderBaseline({
      providers: [
        {
          name: "marginalia",
          execute: async () => {
            await fetchSearchHtml("marginalia", "https://benchmark.timeout.example/", { acceptLanguage: "en" });
            return [];
          },
        },
        {
          name: "bing",
          execute: async () => [
            { title: "fixture", url: "https://public.example/", snippet: "fixture", source: "bing" },
          ],
        },
      ],
      queries: [{ query: "fixture", locale: "en" }],
      mode: "fallback",
      repeats: 1,
      maxAttempts: 2,
      delayMs: 0,
    }),
  );
  await vi.advanceTimersByTimeAsync(1000);
  const result = await pending;
  expect(result.result.attempts[0]).toMatchObject({
    provider: "marginalia",
    status: "error",
    error: "provider-error",
    phaseTimings: { validationTimeouts: 1 },
  });
  expect(result.result.runs[0]).toMatchObject({ resultCount: 1, durationMs: 1000 });
  expect(result.result.attempts[1].phaseTimings).not.toHaveProperty("validationTimeouts");
});

it("leaves Bing validation unbounded by the optional provider precheck limit", async () => {
  vi.mocked(dns.resolve4).mockImplementationOnce(
    () => new Promise((resolve) => setTimeout(() => resolve(["93.184.216.34"]), 2000)) as never,
  );
  const pending = fetchSearchHtml("bing", "https://bing.timeout.example/search", { acceptLanguage: "en" });
  await vi.advanceTimersByTimeAsync(2000);
  expect(await pending).toBe("fixture");
  expect(transport).toHaveBeenCalledTimes(1);
});

it("ends the precheck timer before a slow successful HTTP response", async () => {
  transport.mockImplementationOnce(
    () => new Promise((resolve) => setTimeout(() => resolve(new Response("slow body")), 1500)),
  );
  const timing = createProviderTimings();
  const pending = withProviderTimings(timing, () =>
    fetchSearchHtml("marginalia", "https://fast.timeout.example/search", { acceptLanguage: "en" }),
  );
  await vi.advanceTimersByTimeAsync(1500);
  expect(await pending).toBe("slow body");
  expect(snapshotProviderTimings(timing)).not.toHaveProperty("validationTimeouts");
});

it("preserves caller cancellation and denies late cache insertion", async () => {
  let complete!: (value: string[]) => void;
  vi.mocked(dns.resolve4).mockImplementationOnce(
    () =>
      new Promise<string[]>((resolve) => {
        complete = resolve;
      }) as never,
  );
  const controller = new AbortController();
  const url = "https://cancel.timeout.example/search";
  const timing = createProviderTimings();
  const pending = withProviderTimings(timing, () =>
    fetchSearchHtml("duckduckgo", url, { acceptLanguage: "en" }, { signal: controller.signal }),
  ).catch((e) => e);
  controller.abort(new Error("caller cancelled"));
  expect(await pending).toBe(controller.signal.reason);
  complete(["93.184.216.34"]);
  await vi.advanceTimersByTimeAsync(1100);
  expect(transport).not.toHaveBeenCalled();
  await fetchSearchHtml("duckduckgo", url, { acceptLanguage: "en" });
  expect(dns.resolve4).toHaveBeenCalledTimes(2);
  expect(snapshotProviderTimings(timing)).not.toHaveProperty("validationTimeouts");
});

it("waits for both DNS families and rejects a private answer before the deadline", async () => {
  vi.mocked(dns.resolve6).mockImplementationOnce(
    () => new Promise((resolve) => setTimeout(() => resolve(["::1"]), 900)) as never,
  );
  const pending = fetchSearchHtml("marginalia", "https://mixed.timeout.example/search", { acceptLanguage: "en" }).catch(
    (e) => e,
  );
  await vi.advanceTimersByTimeAsync(899);
  expect(transport).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(await pending).toMatchObject({ name: "BlockedFetchUrlError" });
  expect(transport).not.toHaveBeenCalled();
});

it("reuses a completed precheck on a same-origin redirect and blocks cross-origin redirects", async () => {
  transport.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "/next" } }));
  expect(await fetchSearchHtml("duckduckgo", "https://redirect.timeout.example/search", { acceptLanguage: "en" })).toBe(
    "fixture",
  );
  expect(dns.resolve4).toHaveBeenCalledTimes(1);
  expect(transport).toHaveBeenCalledTimes(2);
  transport.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://other.example/" } }));
  await expect(
    fetchSearchHtml("duckduckgo", "https://redirect.timeout.example/search", { acceptLanguage: "en" }),
  ).rejects.toThrow("cross-origin");
  expect(transport).toHaveBeenCalledTimes(3);
});

it.each([
  ["hit", 0, ["duckduckgo", "bing"], 2700],
  ["hit", 1500, ["duckduckgo", "bing"], 4200],
  ["empty", 0, ["duckduckgo", "bing", "marginalia"], 2700],
  ["absent", 0, ["duckduckgo", "marginalia"], 1000],
] as const)(
  "avoids consecutive validation waits while retaining recovery with Bing %s and %i ms pacing",
  async (bing, delayMs, order, durationMs) => {
    const seen: string[] = [];
    vi.mocked(dns.resolve4).mockImplementation((host) => {
      seen.push(host);
      return new Promise(() => {}) as never;
    });
    const hit = (source: string) => [{ title: "fixture", url: "https://public.example/", snippet: "fixture", source }];
    const pending = withProviderRequestBudget(3, () =>
      runProviderBaseline({
        providers: [
          {
            name: "duckduckgo",
            execute: async () => {
              await fetchSearchHtml("duckduckgo", "https://ddg.stall.example/", { acceptLanguage: "en" });
              return [];
            },
          },
          {
            name: "marginalia",
            execute: async () => {
              if (bing === "hit")
                await fetchSearchHtml("marginalia", "https://peer.stall.example/", { acceptLanguage: "en" });
              return hit("marginalia");
            },
          },
          ...(bing === "absent"
            ? []
            : [
                {
                  name: "bing",
                  execute: async () => {
                    await new Promise((resolve) => setTimeout(resolve, 1700));
                    return bing === "hit" ? hit("bing") : [];
                  },
                },
              ]),
        ],
        queries: [{ query: "fixture", locale: "en" }],
        mode: "fallback",
        repeats: 1,
        maxAttempts: 3,
        delayMs,
      }),
    );
    await vi.advanceTimersByTimeAsync(5000);
    const { result, network } = await pending;
    expect(result.attempts[0]).toMatchObject({ error: "provider-error", phaseTimings: { validationTimeouts: 1 } });
    expect(result.attempts.map((a) => a.provider)).toEqual(order);
    expect(seen).toEqual(["ddg.stall.example"]);
    expect(network.requests).toBe(1);
    expect(result.runs[0]).toMatchObject({ resultCount: 1, durationMs, pacingMs: delayMs });
  },
);
