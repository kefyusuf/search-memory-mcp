import { describe, expect, it, vi } from "vitest";
import { bingEmpty, delay, direct, empty, fixture, hit, locale, transport, wait } from "./cooldown-fixture.js";
import { withProviderRequestBudget } from "../providers/request-budget.js";
import { buildProviders } from "../providers/registry.js";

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

  it.each([
    ["hit", direct, 13, 2, 1200],
    ["empty", empty, 15, 0, 1350],
    ["challenge", wait(1), 12, 0, 1350],
  ] as const)("paces eight abandoned waits with a %s continuation", async (_kind, continuation, hops, wins, maxMs) => {
    for (const paced of [false, true]) {
      const s = fixture({ page: wait(1), continuation, firstMs: 100, continuationMs: 100, bingMs: 150 });
      if (!paced) vi.spyOn(s.healthTracker, "recordWaitOutcome").mockImplementation(() => {});
      s.healthTracker.recordChallenge("duckduckgo");
      vi.advanceTimersByTime(125000);
      const windows = [];
      for (let i = 0; i < 8; i++) {
        const at = s.attempts.length;
        const pending = withProviderRequestBudget(3, () => s.run({ query: `post pause ${i}` }));
        await vi.advanceTimersByTimeAsync(5000);
        const { result, network } = await pending;
        const ms = s.attempts.slice(at).reduce((sum, a) => sum + a.durationMs, 0);
        expect(network).toMatchObject({ rejected: 0, peakConcurrency: 1 });
        expect(result.length).toBeGreaterThan(0);
        windows.push({ source: result[0]!.source, requests: network.requests, ms });
        // Keep the observed 5.2 s gap outside each request.
        vi.advanceTimersByTime(ms + 200);
      }
      expect(s.healthTracker.isChallengeCoolingDown("duckduckgo")).toBe(false);
      expect(s.healthTracker.getSnapshot("duckduckgo")).toMatchObject({ state: "half-open", available: true });
      expect(windows.reduce((sum, w) => sum + w.requests, 0)).toBe(paced ? hops : 16);
      expect(windows.filter((w) => w.source === "marginalia")).toHaveLength(paced ? wins : 0);
      expect(Math.max(...windows.map((w) => w.ms))).toBe(paced ? maxMs : 250);
    }
  });

  it.each(["rate limit", "ordinary outage", "custom order", "long wait"])(
    "preserves the ordinary wait path for %s",
    async (kind) => {
      const s = fixture({ page: wait(kind === "long wait" ? 2 : 1) });
      if (kind === "rate limit") s.healthTracker.recordRateLimit("duckduckgo", 60000);
      else if (kind === "ordinary outage") for (let i = 0; i < 5; i++) s.healthTracker.record("duckduckgo", false);
      else s.healthTracker.recordChallenge("duckduckgo");
      vi.advanceTimersByTime(125000);
      const providers = [...s.providers];
      if (kind === "custom order") providers.splice(2, 0, { name: "custom", execute: async () => [] });
      for (let i = 0; i < 4; i++) {
        const pending = s.run({ providers });
        await vi.advanceTimersByTimeAsync(5500);
        expect((await pending)[0]?.source).toBe("bing");
      }
      expect(s.calls.map((c) => c.name)).toEqual(Array(4).fill(["marginalia", "bing"]).flat());
    },
  );

  it("only counts unclaimed waits and drops the short history after an intervening hit", async () => {
    const s = fixture({ page: wait(1) });
    s.healthTracker.recordChallenge("duckduckgo");
    vi.advanceTimersByTime(125000);
    expect((await s.run())[0]?.source).toBe("bing");
    transport.mockResolvedValueOnce(new Response(direct));
    expect((await s.run())[0]?.source).toBe("marginalia");
    expect((await s.run())[0]?.source).toBe("bing");
    expect(s.healthTracker.isPacingWaits("duckduckgo")).toBe(false);
    expect((await s.run())[0]?.source).toBe("bing");
    expect(s.healthTracker.isPacingWaits("duckduckgo")).toBe(true);
  });

  it("limits pacing to thirty seconds and admits just one in-flight wait after ten", async () => {
    const s = fixture({ page: wait(1) });
    const tracker = s.healthTracker;
    tracker.recordChallenge("duckduckgo");
    vi.advanceTimersByTime(125000);
    await s.run();
    vi.advanceTimersByTime(30000);
    await s.run();
    expect(tracker.isPacingWaits("duckduckgo")).toBe(false);
    await s.run();
    expect(tracker.isPacingWaits("duckduckgo")).toBe(true);
    expect(tracker.isChallengeCoolingDown("duckduckgo")).toBe(false);
    const before = s.calls.length;
    vi.advanceTimersByTime(9999);
    expect((await s.run())[0]?.source).toBe("bing");
    vi.advanceTimersByTime(1);
    const pending = s.run();
    await vi.advanceTimersByTimeAsync(0);
    expect((await s.run())[0]?.source).toBe("bing");
    await vi.advanceTimersByTimeAsync(1000);
    expect((await pending)[0]?.source).toBe("marginalia");
    expect(s.calls.slice(before).map((c) => c.name)).toEqual(["bing", "marginalia", "bing", "resume"]);
    vi.advanceTimersByTime(19000);
    expect(tracker.isPacingWaits("duckduckgo")).toBe(false);
    await s.run();
    expect(s.attempts.at(-2)?.status).toBe("deferred");
  });

  it("keeps the ordinary continuation if Bing fails and ignores fulfilled handoffs", async () => {
    const s = fixture({ page: wait(1), bing: bingEmpty });
    s.healthTracker.recordChallenge("duckduckgo");
    vi.advanceTimersByTime(125000);
    for (let i = 0; i < 3; i++) {
      const pending = s.run();
      await vi.advanceTimersByTimeAsync(5500);
      expect((await pending)[0]?.source).toBe("marginalia");
      expect(s.attempts.at(-1)).toMatchObject({ resumed: true, status: "ok" });
    }
    expect(s.healthTracker.isPacingWaits("duckduckgo")).toBe(false);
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

  it("ends wait pacing as soon as DDG recovers or starts another challenge", async () => {
    for (const success of [false, true]) {
      const s = fixture({ page: wait(1) });
      const tracker = s.healthTracker;
      tracker.recordChallenge("duckduckgo");
      vi.advanceTimersByTime(125000);
      await s.run();
      await s.run();
      expect(tracker.isPacingWaits("duckduckgo")).toBe(true);
      expect(tracker.tryAcquire("duckduckgo")).toBe(true);
      if (success) tracker.record("duckduckgo", true);
      else tracker.recordChallenge("duckduckgo");
      expect(tracker.isPacingWaits("duckduckgo")).toBe(false);
      expect(tracker.tryAcquireChallengeTrial("duckduckgo")).toBeUndefined();
      vi.advanceTimersByTime(5000);
      const release = tracker.tryAcquireChallengeTrial("duckduckgo");
      expect(!!release).toBe(!success);
      release?.();
    }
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
