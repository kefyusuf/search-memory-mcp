import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runProviderBaseline } from "../eval/provider-benchmark.js";
import { type SearchProvider, ProviderChallengeError } from "../providers/base.js";
import { ProviderHealthTracker } from "../providers/health.js";
import { buildProviders } from "../providers/registry.js";
import { withProviderRequestBudget } from "../providers/request-budget.js";
import { executeProviderSearch, type ProviderAttempt } from "../search/executor.js";

const transport = vi.hoisted(() => vi.fn());
vi.mock("../security/guarded-fetch.js", () => ({ guardedHttpFetch: transport }));
const locale = { market: "en-US", acceptLanguage: "en-US,en;q=0.9" };
const direct = '<main><h2><a href="https://independent.example/">Fixture</a></h2></main>';
const empty =
  '<main>No search results found. Try different search terms, or spelling variations.<h1 class="sr-only">Results</h1></main>';
const wait = (seconds: number) =>
  `<title>Wait A Moment</title><main><span id="countdown" data-tr="${seconds}"></span><noscript><a href="/continue">continue</a></noscript></main>`;
const hit = '<ol id="b_results"><li class="b_algo"><h2><a href="https://bing.example/">Fixture</a></h2></li></ol>';
const bingEmpty = '<ol id="b_results"><li class="b_no">There are no results.</li></ol>';
const challenge = '<form id="challenge-form" action="/anomaly.js">Verification</form>';
const delay = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const timeout = new AbortController();
    setTimeout(() => timeout.abort(new DOMException("timed out", "TimeoutError")), ms);
    return timeout.signal;
  });
  transport.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function fixture({
  page = direct,
  firstMs = 0,
  bingMs = 0,
  ddgMs = 0,
  bing = hit,
  cache = true,
  continuation = direct,
  continuationMs = 0,
} = {}) {
  const healthTracker = new ProviderHealthTracker();
  const providers = buildProviders(["duckduckgo", "marginalia", "bing"], { cacheEmptyResults: cache });
  const attempts: ProviderAttempt[] = [];
  const calls: { name: string; at: number }[] = [];
  transport.mockImplementation(async (url: string, { signal }: { signal: AbortSignal }) => {
    const { hostname, pathname } = new URL(url);
    const name =
      hostname === "www.bing.com"
        ? "bing"
        : hostname === "lite.duckduckgo.com"
          ? "ddg"
          : pathname === "/continue"
            ? "resume"
            : "marginalia";
    calls.push({ name, at: performance.now() });
    const ms = name === "bing" ? bingMs : name === "resume" ? continuationMs : name === "ddg" ? ddgMs : firstMs;
    if (ms) await delay(ms, signal);
    return new Response(name === "bing" ? bing : name === "resume" ? continuation : name === "ddg" ? challenge : page);
  });
  const run = (extra: Partial<Parameters<typeof executeProviderSearch>[0]> = {}) =>
    executeProviderSearch({
      providers,
      healthTracker,
      query: "fixture",
      locale,
      strategy: "fallback",
      onAttempt: (a) => attempts.push(a),
      ...extra,
    });
  const ready = () => {
    healthTracker.recordChallenge("duckduckgo");
    vi.advanceTimersByTime(5000);
  };
  return { providers, healthTracker, calls, attempts, run, ready };
}

describe("spaced Marginalia priority during a confirmed DDG challenge cooldown", () => {
  it.each([true, false])(
    "protects the initial search, allows a cold direct hit and spaces subsequent opportunities (cache=%s)",
    async (cache) => {
      const s = fixture({ cache });
      const names = s.providers.map((p) => p.name);
      const winner = async () => (await s.run())[0]?.source;
      expect(await winner()).toBe("bing");
      vi.advanceTimersByTime(4999);
      expect(await winner()).toBe("bing");
      vi.advanceTimersByTime(1);
      expect(await winner()).toBe("marginalia");
      vi.advanceTimersByTime(9999);
      expect(await winner()).toBe("bing");
      vi.advanceTimersByTime(1);
      expect(await winner()).toBe("marginalia");
      expect(s.calls.map((c) => c.name)).toEqual(["ddg", "bing", "bing", "marginalia", "bing", "marginalia"]);
      expect(s.providers.map((p) => p.name)).toEqual(names);
      expect(s.healthTracker.getSnapshot("duckduckgo")).toMatchObject({
        recentAttempts: 1,
        backoffRemainingMs: 105000,
      });
    },
  );

  it("never extends a challenge, and a new challenge starts a fresh grace period", async () => {
    const s = fixture();
    s.ready();
    s.healthTracker.recordChallenge("duckduckgo");
    expect((await s.run())[0]?.source).toBe("marginalia");
    vi.advanceTimersByTime(115000);
    expect(s.healthTracker.isChallengeCoolingDown("duckduckgo")).toBe(false);
    expect(s.healthTracker.tryAcquire("duckduckgo")).toBe(true);
    s.healthTracker.recordChallenge("duckduckgo");
    expect((await s.run())[0]?.source).toBe("bing");
    vi.advanceTimersByTime(5000);
    expect((await s.run())[0]?.source).toBe("marginalia");
  });

  it("admits just one concurrent trial, including a slow caller, and releases after cancellation", async () => {
    const s = fixture();
    s.ready();
    const controller = new AbortController();
    const m = s.providers[1]!;
    const original = m.executeWithDeferredWait!;
    const entered = vi.fn();
    m.executeWithDeferredWait = async (_q, _locale, signal) => {
      entered();
      await delay(30000, signal);
      return [];
    };
    const pending = s.run({ signal: controller.signal });
    await vi.advanceTimersByTimeAsync(0);
    expect(entered).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(11000);
    expect((await s.run())[0]?.source).toBe("bing");
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
    expect(s.healthTracker.getSnapshot("marginalia").recentFailures).toBe(0);
    expect(s.calls.map((c) => c.name)).toEqual(["bing"]);
    m.executeWithDeferredWait = original;
    vi.advanceTimersByTime(10000);
    expect((await s.run())[0]?.source).toBe("marginalia");
  });

  it("keeps cached misses visible and does not consume the next opportunity", async () => {
    const s = fixture();
    s.ready();
    const marginalia = s.providers[1]!;
    const cached = vi.spyOn(marginalia, "hasCachedEmpty").mockReturnValue(true);
    expect((await s.run())[0]?.source).toBe("bing");
    expect(s.attempts[1]).toMatchObject({ provider: "marginalia", status: "empty", cachedEmpty: true });
    cached.mockRestore();
    expect((await s.run({ query: "different" }))[0]?.source).toBe("marginalia");
  });

  it("does not let a short local cutoff disable a slower last-source recovery", async () => {
    const s = fixture({ firstMs: 2200 });
    s.ready();
    s.healthTracker.record("marginalia", true);
    for (let i = 0; i < 5; i++) {
      const pending = withProviderRequestBudget(2, () => s.run());
      await vi.advanceTimersByTimeAsync(10000);
      const { result, network } = await pending;
      expect(result[0]?.source).toBe("bing");
      expect(network).toMatchObject({ requests: 2, rejected: 0, peakConcurrency: 1 });
    }
    expect(s.healthTracker.hasRecentSuccess("marginalia")).toBe(false);
    expect(s.providers[1]!.hasCachedEmpty?.("fixture", locale)).toBe(false);
    expect(s.healthTracker.getSnapshot("marginalia")).toMatchObject({ state: "closed", recentFailures: 0 });
    expect(s.attempts.filter((a) => a.error?.includes("trial"))).toHaveLength(5);
    s.healthTracker.recordRateLimit("bing", 60000);
    const pending = s.run();
    await vi.advanceTimersByTimeAsync(2200);
    expect((await pending)[0]?.source).toBe("marginalia");
    expect(s.attempts.at(-1)).toMatchObject({ durationMs: 2200, status: "ok" });
  });

  it("passes caller cancellation through a quick first page without starting Bing", async () => {
    const s = fixture({ firstMs: 1600 });
    s.ready();
    const controller = new AbortController();
    const pending = s.run({ signal: controller.signal });
    await vi.advanceTimersByTimeAsync(899);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.calls.map((c) => c.name)).toEqual(["marginalia"]);
    expect(s.healthTracker.getSnapshot("marginalia").recentFailures).toBe(0);
  });

  it("retains a real Retry-After while Bing recovers and later trials are spaced", async () => {
    const s = fixture();
    s.ready();
    transport.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "60" } }));
    expect((await s.run())[0]?.source).toBe("bing");
    vi.advanceTimersByTime(10000);
    expect((await s.run())[0]?.source).toBe("bing");
    expect(s.healthTracker.getSnapshot("marginalia")).toMatchObject({ state: "open", backoffRemainingMs: 50000 });
    expect(s.attempts.filter((a) => a.provider === "marginalia").map((a) => a.status)).toEqual(["error", "backoff"]);
    expect(transport).toHaveBeenCalledTimes(3);
  });

  it("cuts off a stalled response body and observes the network ceiling before dispatching Bing", async () => {
    const s = fixture();
    s.ready();
    transport.mockImplementationOnce(
      async (_url: string, { signal }: { signal: AbortSignal }) =>
        new Response(
          new ReadableStream({
            start(stream) {
              signal.addEventListener("abort", () => stream.error(signal.reason), { once: true });
            },
          }),
        ),
    );
    const pending = withProviderRequestBudget(1, () => s.run());
    await vi.advanceTimersByTimeAsync(2000);
    const { network, result } = await pending;
    expect(result).toEqual([]);
    expect(network).toMatchObject({ requests: 1, rejected: 1, peakConcurrency: 1 });
    expect(transport).toHaveBeenCalledOnce();
    expect(s.attempts[1]).toMatchObject({ status: "error", durationMs: 1800, phaseTimings: { bodyMs: 1800 } });
    expect(s.healthTracker.getSnapshot("marginalia").recentFailures).toBe(0);
  });

  it.each(["empty", "error", "filtered", "challenge"])(
    "preserves a last-source Bing hit after a %s trial",
    async (kind) => {
      const s = fixture({ page: kind === "empty" ? empty : direct });
      s.ready();
      if (kind === "error" || kind === "challenge")
        s.providers[1]!.executeWithDeferredWait = async () => {
          throw kind === "error" ? new Error("outage") : new ProviderChallengeError("marginalia");
        };
      const result = await s.run({ resultFilter: (rows) => rows.filter((r) => r.source !== "marginalia") });
      expect(result[0]?.source).toBe("bing");
      expect(s.attempts.map((a) => a.provider)).toEqual(["duckduckgo", "marginalia", "bing"]);
      expect(s.attempts[0]?.status).toBe("backoff");
      expect(s.attempts[1]?.status).toBe(kind === "filtered" ? "ok" : kind === "empty" ? "empty" : "error");
      expect(s.healthTracker.isChallengeCoolingDown("marginalia")).toBe(kind === "challenge");
      expect(vi.mocked(AbortSignal.timeout).mock.calls.slice(-2)).toEqual([[15000], [15000]]);
    },
  );

  it("does not exhaust scarce remaining time or reorder an intervening custom peer", async () => {
    const s = fixture();
    s.ready();
    const prior: SearchProvider = {
      name: "prior",
      execute: async () => {
        await delay(2200);
        return [];
      },
    };
    const pending = s.run({ providers: [prior, ...s.providers] });
    await vi.advanceTimersByTimeAsync(2200);
    expect((await pending)[0]?.source).toBe("bing");
    const providers = [...s.providers];
    providers.splice(2, 0, { name: "custom", execute: async () => [] });
    expect((await s.run({ providers }))[0]?.source).toBe("bing");
    expect(s.attempts.slice(-3).map((a) => a.provider)).toEqual(["duckduckgo", "custom", "bing"]);
    expect((await s.run())[0]?.source).toBe("marginalia");
  });

  it.each(["expired", "rate-limit", "outage", "absent", "bing-probe", "aggregate"])(
    "keeps the regular Marginalia budget for %s",
    async (mode) => {
      const s = fixture({ firstMs: 1900 });
      const tracker = s.healthTracker;
      if (mode === "outage") for (let i = 0; i < 5; i++) tracker.record("duckduckgo", false);
      else if (mode === "rate-limit") tracker.recordRateLimit("duckduckgo", 60000);
      else tracker.recordChallenge("duckduckgo");
      if (mode === "bing-probe") tracker.recordRateLimit("bing", 1000);
      vi.advanceTimersByTime(mode === "expired" ? 120000 : 5000);
      const acquire = vi.spyOn(tracker, "tryAcquireChallengeTrial");
      const pending = s.run({
        strategy: mode === "aggregate" ? "aggregate" : "fallback",
        providers: mode === "absent" ? s.providers.slice(1) : s.providers,
      });
      await vi.advanceTimersByTimeAsync(2000);
      expect((await pending).some((r) => r.source === "marginalia")).toBe(true);
      expect(acquire).not.toHaveBeenCalled();
    },
  );

  it("keeps a half-open Marginalia behind healthy Bing without spending its probe", async () => {
    const s = fixture();
    s.healthTracker.recordRateLimit("marginalia", 1000);
    s.ready();
    expect((await s.run())[0]?.source).toBe("bing");
    expect(s.calls.map((c) => c.name)).toEqual(["bing"]);
    expect(s.healthTracker.getSnapshot("marginalia")).toMatchObject({ state: "half-open", available: true });
  });

  it.each([0.25, 1, 2])(
    "hands off a %s second wait with limited headroom and resumes after a Bing miss",
    async (seconds) => {
      const s = fixture({ page: wait(seconds), firstMs: 100, bing: bingEmpty, bingMs: 50, continuationMs: 50 });
      s.ready();
      const prior = {
        name: "prior",
        execute: async () => {
          await delay(1000);
          return [];
        },
      };
      const pending = withProviderRequestBudget(4, () => s.run({ providers: [prior, ...s.providers] }));
      await vi.advanceTimersByTimeAsync(4000);
      const { result, network } = await pending;
      expect(result[0]?.source).toBe("marginalia");
      expect(s.calls.map((c) => c.name)).toEqual(["marginalia", "bing", "bing", "resume"]);
      expect(s.calls[3]!.at - s.calls[0]!.at).toBeGreaterThanOrEqual(100 + seconds * 1000);
      expect(s.attempts.map((a) => a.status)).toEqual(["empty", "backoff", "deferred", "empty", "ok"]);
      expect(s.attempts.at(-1)?.resumed).toBe(true);
      expect(network).toMatchObject({ requests: 4, rejected: 0, peakConcurrency: 1 });
    },
  );

  it.each([
    [0, 400, 1, "marginalia"],
    [400, 500, 1, "marginalia"],
    [401, 400, 1, "bing"],
    [0, 501, 1, "bing"],
    [0, 100, 1.001, "bing"],
    [0, 100, 2, "bing"],
  ] as const)(
    "preserves both budgets after %i ms of prior work, %i ms first page and %s s wait",
    async (spent, firstMs, seconds, winner) => {
      const s = fixture({ page: wait(seconds), firstMs, continuationMs: 300, bingMs: 250 });
      s.ready();
      const prior = {
        name: "prior",
        execute: async () => {
          await delay(spent);
          return [];
        },
      };
      const pending = withProviderRequestBudget(2, () => s.run({ providers: [prior, ...s.providers] }));
      await vi.advanceTimersByTimeAsync(5000);
      const { result, network } = await pending;
      expect(result[0]?.source).toBe(winner);
      expect(s.calls.map((c) => c.name)).toEqual(["marginalia", winner === "bing" ? "bing" : "resume"]);
      expect(s.calls[1]!.at - s.calls[0]!.at).toBe(firstMs + (winner === "bing" ? 0 : seconds * 1000));
      expect(network).toMatchObject({ requests: 2, rejected: 0, peakConcurrency: 1 });
    },
  );

  it.each(["empty", "challenge", "stalled"])("returns to Bing exactly once after a %s continuation", async (kind) => {
    const s = fixture({
      page: wait(1),
      firstMs: 400,
      continuation: kind === "challenge" ? wait(1) : empty,
      continuationMs: kind === "stalled" ? 2300 : 200,
      bingMs: 2000,
    });
    s.ready();
    const pending = withProviderRequestBudget(3, () => s.run());
    await vi.advanceTimersByTimeAsync(5000);
    const { network, result } = await pending;
    expect(s.calls.map((c) => c.name)).toEqual(["marginalia", "resume", "bing"]);
    expect(result[0]?.source).toBe("bing");
    expect(s.attempts.reduce((sum, a) => sum + a.durationMs, 0)).toBe(kind === "stalled" ? 4500 : 3600);
    expect(s.healthTracker.isChallengeCoolingDown("marginalia")).toBe(kind === "challenge");
    expect(network).toMatchObject({ requests: 3, rejected: 0, peakConcurrency: 1 });
  });

  it("cancels inside an admitted wait without a continuation or a Bing request", async () => {
    const s = fixture({ page: wait(1), firstMs: 150 });
    s.ready();
    const controller = new AbortController();
    const pending = s.run({ signal: controller.signal });
    await vi.advanceTimersByTimeAsync(1000);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(s.calls.map((c) => c.name)).toEqual(["marginalia"]);
    expect(s.healthTracker.getSnapshot("marginalia").recentFailures).toBe(0);
  });
});

describe("Marginalia recovery opportunities", () => {
  const tr = { market: "tr-TR", acceptLanguage: "tr-TR,tr;q=0.9,en;q=0.8" };
  it("avoids a third clean miss and preserves a trial for a different market", async () => {
    const s = fixture({ page: empty });
    s.ready();
    for (const query of ["first", "second"]) {
      expect((await s.run({ query, locale: tr }))[0]?.source).toBe("bing");
      vi.advanceTimersByTime(10000);
    }
    const { result, network } = await withProviderRequestBudget(3, () => s.run({ query: "third", locale: tr }));
    expect(result[0]?.source).toBe("bing");
    expect(network.requests).toBe(1);
    transport.mockResolvedValueOnce(new Response(direct));
    expect((await s.run({ query: "unrelated", locale }))[0]?.source).toBe("marginalia");
  });

  it("yields only the lead and still recovers from an empty Bing in the same market", async () => {
    const s = fixture({ page: empty });
    s.ready();
    for (const query of ["miss 1", "miss 2"]) {
      await s.run({ query, locale: tr });
      vi.advanceTimersByTime(10000);
    }
    transport
      .mockResolvedValueOnce(new Response(bingEmpty))
      .mockResolvedValueOnce(new Response(bingEmpty))
      .mockResolvedValueOnce(new Response(direct));
    const pending = withProviderRequestBudget(3, () => s.run({ query: "recovery", locale: tr }));
    await vi.advanceTimersByTimeAsync(250);
    const { result, network } = await pending;
    expect(result[0]?.source).toBe("marginalia");
    expect(network).toMatchObject({ requests: 3, rejected: 0, peakConcurrency: 1 });
    expect(s.attempts.slice(-2).map((a) => a.provider)).toEqual(["bing", "marginalia"]);
    expect(s.providers[1]!.hasCachedEmpty?.("miss 1", tr)).toBe(true);
    transport.mockResolvedValueOnce(new Response(direct));
    expect((await s.run({ query: "next", locale: tr }))[0]?.source).toBe("marginalia");
  });

  it("keeps cached results neutral and never treats a failed or filtered response as a clean miss", async () => {
    const s = fixture({ page: empty });
    s.ready();
    await s.run({ query: "one" });
    vi.advanceTimersByTime(10000);
    await s.run({ query: "one" });
    expect(s.attempts.at(-2)?.cachedEmpty).toBe(true);
    transport.mockResolvedValueOnce(new Response(direct));
    await s.run({ query: "two", resultFilter: (rows) => rows.filter((r) => r.source !== "marginalia") });
    expect(s.attempts.at(-2)?.status).toBe("ok");
    vi.advanceTimersByTime(10000);
    await s.run({ query: "three" });
    vi.advanceTimersByTime(10000);
    transport.mockResolvedValueOnce(new Response(direct));
    expect((await s.run({ query: "new" }))[0]?.source).toBe("marginalia");
  });

  const rateLimited = async (s: ReturnType<typeof fixture>, seconds = 60) => {
    s.ready();
    transport.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": String(seconds) } }));
    expect((await s.run())[0]?.source).toBe("bing");
    expect(s.healthTracker.getSnapshot("marginalia").backoffRemainingMs).toBe(seconds * 1000);
  };

  it("expires the two-miss signal without sliding or sharing it across locale fields or hosted requests", async () => {
    const s = fixture({ page: empty });
    s.ready();
    const m = s.providers[1]!;
    await s.run({ query: "a" });
    vi.advanceTimersByTime(10000);
    await s.run({ query: "b" });
    vi.advanceTimersByTime(19999);
    expect(m.shouldYieldTrial?.(locale)).toBe(true);
    expect(m.shouldYieldTrial?.({ ...locale, acceptLanguage: "en" })).toBe(false);
    expect(m.shouldYieldTrial?.({ ...locale, market: "en-GB" })).toBe(false);
    expect(buildProviders(["marginalia"])[0]?.shouldYieldTrial?.(locale)).toBe(false);
    expect(buildProviders(["marginalia"], { cacheEmptyResults: false })[0]?.shouldYieldTrial).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(m.shouldYieldTrial?.(locale)).toBe(false);
    expect(m.hasCachedEmpty?.("a", locale)).toBe(true);
    transport.mockResolvedValueOnce(new Response(direct));
    expect((await s.run({ query: "fresh" }))[0]?.source).toBe("marginalia");
  });

  it("does not learn a priority penalty from ordinary or aggregate fallback or a cleared request", async () => {
    const s = fixture({ page: empty });
    const m = s.providers[1]!;
    await s.run({ query: "ordinary", providers: [m] });
    await s.run({ query: "aggregate", strategy: "aggregate", providers: [m] });
    expect(m.shouldYieldTrial?.(locale)).toBe(false);
    s.ready();
    await s.run({ query: "first" });
    vi.advanceTimersByTime(10000);
    await s.run({ query: "before clear" });
    expect(m.shouldYieldTrial?.(locale)).toBe(true);
    m.clearCachedEmpty?.();
    expect(m.shouldYieldTrial?.(locale)).toBe(false);
    expect(m.hasCachedEmpty?.("before clear", locale)).toBe(false);
    vi.advanceTimersByTime(10000);
    transport.mockImplementationOnce(async () => {
      await delay(100);
      return new Response(empty);
    });
    const inFlight = s.run({ query: "cleared in flight" });
    await vi.advanceTimersByTimeAsync(50);
    m.clearCachedEmpty?.();
    await vi.advanceTimersByTimeAsync(50);
    expect((await inFlight)[0]?.source).toBe("bing");
    vi.advanceTimersByTime(10000);
    await s.run({ query: "after clear" });
    expect(m.hasCachedEmpty?.("cleared in flight", locale)).toBe(false);
    expect(m.shouldYieldTrial?.(locale)).toBe(false);
  });

  it("a cached half-open lookup cannot consume the next live recovery", async () => {
    const s = fixture();
    await rateLimited(s);
    vi.advanceTimersByTime(60000);
    const cached = vi.spyOn(s.providers[1]!, "hasCachedEmpty").mockReturnValue(true);
    await s.run({ query: "cached", providers: [s.providers[1]!] });
    expect(s.attempts.at(-1)?.cachedEmpty).toBe(true);
    cached.mockRestore();
    expect((await s.run({ query: "live" }))[0]?.source).toBe("marginalia");
  });

  it("keeps the full Retry-After even if a late failure crosses the circuit threshold", async () => {
    const s = fixture();
    for (let i = 0; i < 3; i++) s.healthTracker.record("marginalia", false);
    await rateLimited(s, 300);
    vi.advanceTimersByTime(1000);
    s.healthTracker.record("marginalia", false);
    expect(s.healthTracker.getSnapshot("marginalia").backoffRemainingMs).toBe(299000);
  });

  it("never charges a late trial failure to a subsequent DDG challenge", async () => {
    const s = fixture();
    s.ready();
    vi.advanceTimersByTime(114900);
    transport.mockImplementationOnce(async () => {
      await delay(300);
      return new Response(null, { status: 503 });
    });
    const previous = s.run();
    await vi.advanceTimersByTimeAsync(100);
    expect(s.healthTracker.tryAcquire("duckduckgo")).toBe(true);
    s.healthTracker.recordChallenge("duckduckgo");
    await vi.advanceTimersByTimeAsync(200);
    expect((await previous)[0]?.source).toBe("bing");
    vi.advanceTimersByTime(4800);
    expect((await s.run())[0]?.source).toBe("marginalia");
  });

  it("sits out one extra trial after a transport failure without disabling last-source fallback", async () => {
    const s = fixture();
    s.ready();
    transport.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect((await s.run())[0]?.source).toBe("bing");
    expect(s.providers[1]!.hasCachedEmpty?.("fixture", locale)).toBe(false);
    vi.advanceTimersByTime(10000);
    expect((await s.run())[0]?.source).toBe("bing");
    expect((await s.run({ providers: s.providers.slice(0, 2) }))[0]?.source).toBe("marginalia");
    vi.advanceTimersByTime(10000);
    expect((await s.run())[0]?.source).toBe("marginalia");
  });

  it("honors Retry-After through its last millisecond and admits only one bounded recovery", async () => {
    const s = fixture({ firstMs: 400 });
    await rateLimited(s);
    vi.advanceTimersByTime(59999);
    expect((await s.run())[0]?.source).toBe("bing");
    vi.advanceTimersByTime(1);
    const probe = s.run();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.healthTracker.getSnapshot("marginalia")).toMatchObject({ state: "half-open", available: false });
    expect((await s.run())[0]?.source).toBe("bing");
    await vi.advanceTimersByTimeAsync(400);
    expect((await probe)[0]?.source).toBe("marginalia");
    expect(s.calls.map((c) => c.name)).toEqual(["bing", "bing", "marginalia", "bing"]);
    expect(s.healthTracker.getSnapshot("marginalia")).toMatchObject({ state: "closed", recentFailures: 0 });
  });

  it("observes the trial spacing even when the server allows an earlier recovery", async () => {
    const s = fixture();
    await rateLimited(s, 1);
    vi.advanceTimersByTime(9999);
    expect((await s.run())[0]?.source).toBe("bing");
    vi.advanceTimersByTime(1);
    expect((await s.run())[0]?.source).toBe("marginalia");
  });

  it("returns to Bing after a failed recovery and reopens the circuit with exponential backoff", async () => {
    const s = fixture();
    await rateLimited(s);
    vi.advanceTimersByTime(60000);
    transport.mockResolvedValueOnce(new Response(null, { status: 500 }));
    expect((await s.run())[0]?.source).toBe("bing");
    const snapshot = s.healthTracker.getSnapshot("marginalia");
    expect(snapshot.state).toBe("open");
    expect(snapshot.backoffRemainingMs).toBeGreaterThan(120000);
    vi.advanceTimersByTime(snapshot.backoffRemainingMs - 1);
    expect((await s.run())[0]?.source).toBe("bing");
    vi.advanceTimersByTime(1);
    expect((await s.run())[0]?.source).toBe("marginalia");
  });

  it("cancels the recovery without a Bing follow-up or a second immediate probe", async () => {
    const s = fixture({ firstMs: 400 });
    await rateLimited(s, 125);
    vi.advanceTimersByTime(125000);
    const controller = new AbortController();
    const call = s.run({ signal: controller.signal });
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await expect(call).rejects.toMatchObject({ code: "cancelled" });
    expect(s.calls.map((c) => c.name)).toEqual(["bing", "marginalia"]);
    expect(s.healthTracker.getSnapshot("marginalia")).toMatchObject({
      state: "half-open",
      available: true,
      recentFailures: 1,
    });
    expect((await s.run())[0]?.source).toBe("bing");
    vi.advanceTimersByTime(9900);
    const next = s.run();
    await vi.advanceTimersByTimeAsync(400);
    expect((await next)[0]?.source).toBe("marginalia");
  });

  it("bounds a slow recovery after both cooldowns expire and still returns Bing under five seconds", async () => {
    const s = fixture({ firstMs: 2200 });
    await rateLimited(s, 125);
    vi.advanceTimersByTime(125000);
    transport.mockImplementation(async (url: string, { signal }: { signal: AbortSignal }) => {
      const isBing = new URL(url).hostname === "www.bing.com";
      await delay(isBing ? 3000 : 2200, signal);
      return new Response(isBing ? hit : direct);
    });
    const pending = withProviderRequestBudget(2, () => s.run());
    await vi.advanceTimersByTimeAsync(5000);
    const { network, result } = await pending;
    expect(result[0]?.source).toBe("bing");
    expect(network).toMatchObject({ requests: 2, rejected: 0, peakConcurrency: 1 });
    expect(s.attempts.slice(-2).map((a) => a.durationMs)).toEqual([1800, 3000]);
    expect(s.healthTracker.getSnapshot("marginalia")).toMatchObject({
      state: "half-open",
      recentFailures: 1,
      available: true,
    });
  });

  it("does not promote a recovering provider across custom peers or absent DDG", async () => {
    const s = fixture();
    await rateLimited(s);
    vi.advanceTimersByTime(60000);
    expect((await s.run({ providers: s.providers.slice(1) }))[0]?.source).toBe("bing");
    const providers = [...s.providers];
    providers.splice(2, 0, { name: "custom", execute: async () => [] });
    expect((await s.run({ providers }))[0]?.source).toBe("bing");
    expect(s.calls.map((c) => c.name)).toEqual(["bing", "bing", "bing"]);
    expect((await s.run())[0]?.source).toBe("marginalia");
  });

  it("does not allow a shorter concurrent rate-limit to truncate a longer cooldown", async () => {
    const s = fixture();
    await rateLimited(s);
    vi.advanceTimersByTime(1000);
    s.healthTracker.recordRateLimit("marginalia", 1000);
    expect(s.healthTracker.getSnapshot("marginalia").backoffRemainingMs).toBe(59000);
    vi.advanceTimersByTime(58999);
    expect((await s.run())[0]?.source).toBe("bing");
    vi.advanceTimersByTime(1);
    expect((await s.run())[0]?.source).toBe("marginalia");
  });

  it("returns a recovered Marginalia hit after a full cooldown even with a working Bing", async () => {
    const s = fixture();
    s.ready();
    transport.mockResolvedValueOnce(new Response(wait(1))).mockResolvedValueOnce(new Response(wait(1)));
    const blocked = s.run();
    await vi.advanceTimersByTimeAsync(1000);
    expect((await blocked)[0]?.source).toBe("bing");
    const remaining = s.healthTracker.getSnapshot("marginalia").backoffRemainingMs;
    expect(remaining).toBeGreaterThan(0);
    vi.advanceTimersByTime(remaining - 1);
    expect((await s.run())[0]?.source).toBe("bing");
    vi.advanceTimersByTime(1);
    expect((await s.run({ query: "recovered" }))[0]?.source).toBe("marginalia");
    expect(s.healthTracker.getSnapshot("marginalia").state).toBe("closed");
  });

  it("retains recovery eligibility when a deferred trial fails on its continuation", async () => {
    const s = fixture();
    s.ready();
    transport
      .mockResolvedValueOnce(new Response(wait(2)))
      .mockResolvedValueOnce(new Response(bingEmpty))
      .mockResolvedValueOnce(new Response(bingEmpty))
      .mockResolvedValueOnce(new Response(wait(1)));
    const search = s.run();
    await vi.advanceTimersByTimeAsync(2500);
    expect(await search).toEqual([]);
    expect(s.attempts.at(-1)).toMatchObject({ provider: "marginalia", resumed: true, status: "error" });
    expect(s.healthTracker.isChallengeCoolingDown("marginalia")).toBe(true);
    vi.advanceTimersByTime(s.healthTracker.getSnapshot("marginalia").backoffRemainingMs);
    expect((await s.run())[0]?.source).toBe("marginalia");
  });
});

describe("controlled fallback timing and source selection", () => {
  // Use the same assertions with native timers on demand. Only the tracker is aged, never the request clock.
  it.each([
    ["slow Bing after an empty page", empty, 400, hit, 3500, undefined, "bing"],
    ["slow Marginalia when Bing stays empty", direct, 1600, bingEmpty, 250, "marginalia", "marginalia"],
    ["a one-second wait with empty Bing", wait(1), 400, bingEmpty, 250, "marginalia", "marginalia"],
    ["a one-second wait with healthy Bing", wait(1), 250, hit, 250, "bing", "marginalia"],
    ["a two-second wait with healthy Bing", wait(2), 250, hit, 250, "bing", "bing"],
  ] as const)(
    "compares both orders for %s",
    async (label, page, firstMs, bing, bingMs, before, after) => {
      if (process.env.COOLDOWN_PRIORITY_NATIVE === "1") {
        vi.restoreAllMocks();
        vi.useRealTimers();
      }
      for (const priority of [false, true]) {
        const s = fixture({ page, firstMs, bing, bingMs, continuationMs: 100 });
        let age = 0;
        const healthTracker = new ProviderHealthTracker({ now: () => performance.now() + age });
        healthTracker.recordChallenge("duckduckgo");
        age = 5000;
        if (!priority) vi.spyOn(healthTracker, "tryAcquireChallengeTrial").mockReturnValue(undefined);
        const start = performance.now();
        const pending = withProviderRequestBudget(4, () => s.run({ healthTracker }));
        if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(8000);
        const { network, result } = await pending;
        expect(result[0]?.source).toBe(priority ? after : before);
        expect(network).toMatchObject({ rejected: 0, peakConcurrency: 1 });
        expect(s.calls.filter((c) => c.name === "marginalia")).toHaveLength(!priority && before === "bing" ? 0 : 1);
        if (!vi.isFakeTimers()) {
          console.log("native-priority", label, {
            priority,
            ms: Math.round(performance.now() - start),
            source: result[0]?.source,
            requests: network.requests,
          });
        }
      }
    },
    20000,
  );

  it.each([
    ["direct", direct, 400, 250, hit, 400, "marginalia", 1],
    ["slower recovery", direct, 1600, 250, hit, 1600, "marginalia", 1],
    ["timeout", direct, 2200, 250, hit, 2050, "bing", 2],
    ["empty", empty, 400, 250, hit, 650, "bing", 2],
    ["short wait", wait(1), 400, 250, hit, 1400, "marginalia", 2],
    ["deferred", wait(2), 400, 250, hit, 650, "bing", 2],
    ["at target", empty, 400, 4600, hit, 5000, "bing", 2],
    ["no results", empty, 400, 250, bingEmpty, 1150, undefined, 3],
  ] as const)(
    "accounts for unpaced %s outcomes including strict misses",
    async (_label, page, firstMs, bingMs, bing, durationMs, winner, requests) => {
      const s = fixture({ page, firstMs, bingMs, bing });
      s.ready();
      const pending = withProviderRequestBudget(3, () =>
        runProviderBaseline({
          providers: s.providers,
          healthTracker: s.healthTracker,
          mode: "fallback",
          maxAttempts: 3,
          delayMs: 0,
          repeats: 1,
          queries: [{ query: "fixture", locale: "en" }],
        }),
      );
      await vi.advanceTimersByTimeAsync(6000);
      const { result, network } = await pending;
      expect(result.runs[0]).toMatchObject({ durationMs, pacingMs: 0, resultCount: winner ? 1 : 0 });
      expect(result.attempts.find((a) => a.status === "ok")?.provider).toBe(winner);
      expect(network).toMatchObject({ requests, rejected: 0, peakConcurrency: 1 });
      expect(result.runs.filter((r) => r.resultCount && r.durationMs < 5000)).toHaveLength(
        winner && durationMs < 5000 ? 1 : 0,
      );
    },
  );

  it.each([
    ["fast", direct, 400, 1900, "marginalia"],
    ["late", direct, 1600, 4150, "bing"],
    ["empty", empty, 400, 3650, "bing"],
    ["wait", wait(1), 400, 3650, "bing"],
  ] as const)(
    "preserves a result below five seconds with a %s page and benchmark pacing",
    async (_label, page, firstMs, expected, source) => {
      const measure = async (priority: boolean) => {
        const s = fixture({ page, firstMs, ddgMs: 400, bingMs: 250 });
        // Reproduce the previous order by suppressing only the new opportunity.
        if (!priority) vi.spyOn(s.healthTracker, "tryAcquireChallengeTrial").mockReturnValue(undefined);
        const pending = withProviderRequestBudget(30, () =>
          runProviderBaseline({
            providers: s.providers,
            healthTracker: s.healthTracker,
            mode: "fallback",
            maxAttempts: 30,
            delayMs: 1500,
            repeats: 1,
            queries: Array.from({ length: 10 }, (_, i) => ({ query: `fixture ${i}`, locale: "en" })),
          }),
        );
        await vi.advanceTimersByTimeAsync(45000);
        const { result, network } = await pending;
        expect(s.calls.some((c) => c.name === "resume")).toBe(false);
        expect(result.runs.filter((r) => r.durationMs < 5000 && r.resultCount > 0)).toHaveLength(10);
        expect(network).toMatchObject({ rejected: 0, peakConcurrency: 1 });
        return { result, network };
      };
      const baseline = await measure(false);
      expect(baseline.network.requests).toBe(11);
      expect(baseline.result.attempts.filter((a) => a.provider === "bing" && a.status === "ok")).toHaveLength(10);
      expect(Math.max(...baseline.result.runs.map((r) => r.durationMs))).toBe(2150);
      const { result, network } = await measure(true);
      const chosen = result.attempts.filter((a) => a.status === "ok");
      expect(result.runs[1]).toMatchObject({ durationMs: 1750, pacingMs: 1500, resultCount: 1 });
      expect(result.runs[3]).toMatchObject({
        durationMs: expected,
        pacingMs: source === "bing" ? 3000 : 1500,
        resultCount: 1,
      });
      expect(chosen[3]?.provider).toBe(source);
      expect(chosen.filter((a) => a.provider === "bing")).toHaveLength(source === "bing" ? 10 : 8);
      expect(result.attempts.filter((a) => a.provider === "marginalia")).toHaveLength(2);
      expect(network.requests).toBe(source === "bing" ? 13 : 11);
      expect(Math.max(...result.runs.map((r) => r.durationMs))).toBe(Math.max(2150, expected));
    },
  );
  it.each([
    [0, 1799, 1800],
    [0, 1800, 1800],
    [0, 1801, 1800],
    [600, 1199, 1200],
    [600, 1200, 1200],
    [1500, 899, 900],
    [1500, 900, 900],
    [1500, 901, 900],
    [2000, 900, 900],
  ])("accounts for %i ms already spent before a %i ms first page", async (spent, firstMs, limit) => {
    const s = fixture({ firstMs, bingMs: 250 });
    s.ready();
    const prior = {
      name: "prior",
      execute: async () => {
        await delay(spent);
        return [];
      },
    };
    const pending = s.run({ providers: [prior, ...s.providers] });
    await vi.advanceTimersByTimeAsync(4000);
    const results = await pending;
    expect(results[0]?.source).toBe(firstMs < limit ? "marginalia" : "bing");
    expect(s.attempts[2]).toMatchObject({
      provider: "marginalia",
      durationMs: Math.min(firstMs, limit),
      status: firstMs < limit ? "ok" : "error",
    });
    if (firstMs >= limit) expect(s.calls[1]?.at - s.calls[0]!.at).toBe(limit);
  });
});
