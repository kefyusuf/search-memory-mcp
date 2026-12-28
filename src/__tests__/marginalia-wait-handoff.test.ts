import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { createMarginaliaProvider } from "../providers/marginalia-cache.js";
import { buildProviders } from "../providers/registry.js";
import { ProviderChallengeError, type SearchProvider } from "../providers/base.js";
import { ProviderHealthTracker } from "../providers/health.js";
import { executeProviderSearch, type ProviderAttempt } from "../search/executor.js";
import { runProviderBaseline, formatProviderBenchmarkReport } from "../eval/provider-benchmark.js";
import { WEB_SEARCH_OUTPUT_SCHEMA } from "../tools/output-schemas.js";
import { withProviderPhaseObserver } from "../runtime/provider-timing.js";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("../providers/shared.js", () => ({ fetchSearchHtml: fetchMock }));
const locale = { market: "tr-TR", acceptLanguage: "tr-TR,tr;q=0.9" };
const positive =
  '<main><div class="border"><h2><a href="https://independent.example/">Fixture</a></h2><p class="mt-2">text</p></div></main>';
const empty =
  '<main>No search results found. Try different search terms, or spelling variations.<h1 class="sr-only">Results</h1></main>';
const wait = (seconds: number) =>
  `<title>Wait A Moment</title><main><span id="countdown" data-tr="${seconds}"></span><noscript><a href="/continue?token=private-fixture">continue</a></noscript></main>`;
const result = [{ title: "Bing fixture", url: "https://bing.example/", snippet: "text", source: "bing" }];
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const aborted = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", aborted);
      resolve();
    }, ms);
    if (signal?.aborted) aborted();
    else signal?.addEventListener("abort", aborted, { once: true });
  });

function setup({ firstMs = 200, waitSeconds = 2, continuationMs = 100, html = positive, cache = true } = {}) {
  const calls: Array<{ kind: string; at: number }> = [];
  fetchMock.mockImplementation(async (_name, url: string, _locale, options: { signal?: AbortSignal }) => {
    const continuation = url.includes("/continue?");
    calls.push({ kind: continuation ? "continuation" : "initial", at: performance.now() });
    await sleep(continuation ? continuationMs : firstMs, options.signal);
    return continuation ? html : wait(waitSeconds);
  });
  const marginalia = cache
    ? createMarginaliaProvider()
    : buildProviders(["marginalia"], { cacheEmptyResults: false })[0];
  if (!marginalia) throw new Error("fixture provider missing");
  const bing = {
    name: "bing",
    execute: vi.fn<SearchProvider["execute"]>(async (_q, _l, signal) => {
      calls.push({ kind: "bing", at: performance.now() });
      await sleep(250, signal);
      return result;
    }),
  };
  const attempts: ProviderAttempt[] = [];
  const healthTracker = new ProviderHealthTracker();
  const run = (extra: Partial<Parameters<typeof executeProviderSearch>[0]> = {}) =>
    executeProviderSearch({
      providers: [marginalia, bing],
      query: "fixture",
      locale,
      strategy: "fallback",
      healthTracker,
      onAttempt: (a) => attempts.push(a),
      ...extra,
    });
  return { marginalia, bing, attempts, healthTracker, calls, run };
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("honors Marginalia's full upstream wait after preferred Bing is empty during a persisted DDG challenge", async () => {
  const s = setup({ waitSeconds: 1 });
  s.healthTracker.recordChallenge("duckduckgo");
  s.bing.execute.mockResolvedValue([]);
  const pending = s.run({
    providers: [
      {
        name: "duckduckgo",
        execute: async () => {
          throw new Error("must remain in cooldown");
        },
      },
      s.marginalia,
      s.bing,
    ],
  });
  await vi.advanceTimersByTimeAsync(1299);
  expect(s.calls.filter((c) => c.kind === "continuation")).toHaveLength(1);
  expect(
    s.calls.find((c) => c.kind === "continuation")!.at - s.calls.find((c) => c.kind === "initial")!.at,
  ).toBeGreaterThanOrEqual(1200);
  await vi.advanceTimersByTimeAsync(1);
  expect((await pending)[0]?.source).toBe("marginalia");
  expect(s.attempts.map((a) => a.provider)).toEqual(["duckduckgo", "bing", "marginalia"]);
  expect(s.attempts[0]?.status).toBe("backoff");
});

describe("Marginalia wait-aware fallback", () => {
  it.each([true, false])(
    "defers a validated tight-budget wait, without false emptiness or health/cache poisoning (cache=%s)",
    async (cache) => {
      const s = setup({ cache });
      const observed: unknown[] = [];
      const pending = withProviderPhaseObserver(
        (row) => observed.push(row),
        () => s.run(),
      );
      await vi.advanceTimersByTimeAsync(5000);
      expect(await pending).toEqual(result);
      expect(s.calls.map((x) => x.kind)).toEqual(["initial", "bing"]);
      expect(s.attempts.map((x) => [x.provider, x.status])).toEqual([
        ["marginalia", "deferred"],
        ["bing", "ok"],
      ]);
      expect(s.attempts[0]).toMatchObject({ requestedWaitMs: 2000, resultCount: 0 });
      expect(s.healthTracker.getSnapshot("marginalia")).toMatchObject({ recentFailures: 0, recentSuccesses: 0 });
      expect(s.marginalia.hasCachedEmpty?.("fixture", locale) ?? false).toBe(false);
      expect(observed[0]).toMatchObject({ status: "deferred", requestedWaitMs: 2000 });
      expect(JSON.stringify(observed)).not.toContain("private-fixture");
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(["empty", "error", "filtered"])(
    "resumes the same continuation after Bing %s and honors the requested not-before time",
    async (outcome) => {
      const s = setup();
      s.bing.execute.mockImplementation(async () => {
        s.calls.push({ kind: "bing", at: performance.now() });
        await sleep(250);
        if (outcome === "error") throw new Error("fixture Bing failure");
        return outcome === "empty" ? [] : result;
      });
      const pending = s.run({
        resultFilter: (rows) => (outcome === "filtered" ? rows.filter((r) => r.source !== "bing") : rows),
      });
      await vi.advanceTimersByTimeAsync(5000);
      expect((await pending)[0]?.source).toBe("marginalia");
      expect(s.calls.map((x) => x.kind)).toEqual(["initial", "bing", "continuation"]);
      const continuation = s.calls.find((x) => x.kind === "continuation");
      const initial = s.calls.find((x) => x.kind === "initial");
      expect((continuation?.at ?? 0) - (initial?.at ?? 0)).toBeGreaterThanOrEqual(2200);
      expect(s.attempts.map((x) => [x.provider, x.status])).toEqual([
        ["marginalia", "deferred"],
        ["bing", outcome === "error" ? "error" : outcome === "empty" ? "empty" : "ok"],
        ["marginalia", "ok"],
      ]);
      expect(s.attempts.at(-1)).toMatchObject({ resumed: true });
      expect(s.healthTracker.getSnapshot("marginalia")).toMatchObject({
        recentAttempts: 1,
        recentSuccesses: 1,
        recentFailures: 0,
      });
    },
  );

  it("preserves ordinary short-wait positive Marginalia results and preference", async () => {
    const s = setup({ waitSeconds: 0.999 });
    const pending = s.run();
    await vi.advanceTimersByTimeAsync(5000);
    expect((await pending)[0]?.source).toBe("marginalia");
    expect(s.bing.execute).not.toHaveBeenCalled();
    expect(s.attempts.map((x) => x.status)).toEqual(["ok"]);
  });

  it("also hands off a one-second wait when the initial page consumed continuation headroom", async () => {
    const s = setup({ firstMs: 600, waitSeconds: 1 });
    const pending = s.run();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toEqual(result);
    expect(s.calls.map((x) => x.kind)).toEqual(["initial", "bing"]);
    expect(s.attempts[0]).toMatchObject({ status: "deferred", requestedWaitMs: 1000 });
  });

  it.each([true, false])("hands off an exact one-second wait despite ample owned budget (cache=%s)", async (cache) => {
    const s = setup({ firstMs: 200, waitSeconds: 1, cache });
    const pending = s.run();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toEqual(result);
    expect(s.calls.map((c) => c.kind)).toEqual(["initial", "bing"]);
    expect(s.attempts[0]).toMatchObject({ status: "deferred", requestedWaitMs: 1000 });
    expect(s.healthTracker.getSnapshot("marginalia")).toMatchObject({ recentFailures: 0, recentSuccesses: 0 });
    expect(s.marginalia.hasCachedEmpty?.("fixture", locale) ?? false).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["empty", "error", "filtered"])(
    "resumes a one-second continuation after Bing %s without fetching early",
    async (outcome) => {
      const s = setup({ waitSeconds: 1 });
      s.bing.execute.mockImplementation(async () => {
        s.calls.push({ kind: "bing", at: performance.now() });
        await sleep(250);
        if (outcome === "error") throw new Error("fixture failure");
        return outcome === "empty" ? [] : result;
      });
      const pending = s.run({
        resultFilter: (rows) => (outcome === "filtered" ? rows.filter((r) => r.source !== "bing") : rows),
      });
      await vi.advanceTimersByTimeAsync(5000);
      expect((await pending)[0]?.source).toBe("marginalia");
      expect(s.calls.map((c) => c.kind)).toEqual(["initial", "bing", "continuation"]);
      expect(s.calls.find((c) => c.kind === "continuation")?.at).toBe(1200);
      expect(s.attempts.map((a) => [a.provider, a.status])).toEqual([
        ["marginalia", "deferred"],
        ["bing", outcome === "error" ? "error" : outcome === "empty" ? "empty" : "ok"],
        ["marginalia", "ok"],
      ]);
    },
  );

  it("retains direct one-second Marginalia execution and source preference", async () => {
    const s = setup({ waitSeconds: 1 });
    const pending = s.marginalia.execute("fixture", locale);
    await vi.advanceTimersByTimeAsync(5000);
    expect((await pending)[0]?.source).toBe("marginalia");
    expect(s.bing.execute).not.toHaveBeenCalled();
    expect(s.calls.map((c) => c.kind)).toEqual(["initial", "continuation"]);
  });

  it("does not defer an already half-open Marginalia probe", async () => {
    const s = setup();
    let now = 0;
    const tracker = new ProviderHealthTracker({ now: () => now, baseBackoffMs: 100 });
    tracker.recordChallenge("marginalia");
    now = 100;
    s.bing.execute.mockResolvedValue([]);
    const pending = s.run({ healthTracker: tracker });
    await vi.advanceTimersByTimeAsync(5000);
    expect((await pending)[0]?.source).toBe("marginalia");
    expect(s.attempts.map((a) => [a.provider, a.status])).toEqual([
      ["bing", "empty"],
      ["marginalia", "ok"],
    ]);
    expect(tracker.getSnapshot("marginalia").state).toBe("closed");
  });

  it("admits a continuation only once and keeps the requested URL bound to that request", async () => {
    const s = setup();
    const options = { signal: new AbortController().signal, deferWait: true };
    const pending = import("../providers/marginalia.js")
      .then(({ searchMarginalia }) => searchMarginalia("fixture", locale, options))
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(500);
    const deferred = (await pending) as { resume?: (signal?: AbortSignal) => Promise<unknown> };
    expect(typeof deferred.resume).toBe("function");
    const resumed = deferred.resume?.();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await resumed).toBeInstanceOf(Array);
    await expect(deferred.resume?.()).rejects.toThrow("already resumed");
    expect(s.calls.filter((c) => c.kind === "continuation")).toHaveLength(1);
  });

  it.each(["absent", "open", "half-open", "earlier"])("does not hand off to %s Bing", async (state) => {
    const s = setup({ waitSeconds: 1 });
    let now = 0;
    const tracker = new ProviderHealthTracker({ now: () => now, baseBackoffMs: 100 });
    if (state === "open" || state === "half-open") {
      tracker.recordChallenge("bing");
      if (state === "half-open") now = 100;
    }
    if (state === "earlier") s.bing.execute.mockResolvedValue([]);
    const providers =
      state === "absent" ? [s.marginalia] : state === "earlier" ? [s.bing, s.marginalia] : [s.marginalia, s.bing];
    const pending = s.run({ providers, healthTracker: tracker });
    await vi.advanceTimersByTimeAsync(5000);
    expect((await pending)[0]?.source).toBe("marginalia");
    expect(s.attempts.some((a) => (a.status as string) === "deferred")).toBe(false);
  });

  it("keeps aggregate dispatch/coverage unchanged", async () => {
    const s = setup({ waitSeconds: 1 });
    const pending = s.run({ strategy: "aggregate" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(new Set((await pending).map((r) => r.source))).toEqual(new Set(["marginalia", "bing"]));
    expect(s.attempts.some((a) => (a.status as string) === "deferred")).toBe(false);
  });

  it("caches only a validated resumed empty response and respects in-flight clear invalidation", async () => {
    for (const clear of [false, true]) {
      const s = setup({ html: empty });
      s.bing.execute.mockImplementation(async () => {
        if (clear) s.marginalia.clearCachedEmpty?.();
        return [];
      });
      const pending = s.run();
      await vi.advanceTimersByTimeAsync(5000);
      expect(await pending).toEqual([]);
      expect(s.marginalia.hasCachedEmpty?.("fixture", locale)).toBe(!clear);
      expect(s.attempts.at(-1)).toMatchObject({ status: "empty", resumed: true });
    }
  });

  it.each(["peer", "remaining-wait"])(
    "cancels during %s without dispatching a late continuation or penalizing Marginalia",
    async (phase) => {
      const s = setup();
      const controller = new AbortController();
      s.bing.execute.mockImplementation(async (_q, _l, signal) => {
        await sleep(phase === "peer" ? 5000 : 100, signal);
        return [];
      });
      const pending = s.run({ signal: controller.signal }).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(phase === "peer" ? 400 : 600);
      controller.abort();
      await vi.advanceTimersByTimeAsync(5000);
      expect(await pending).toMatchObject({ code: "cancelled" });
      expect(s.calls.filter((x) => x.kind === "continuation")).toHaveLength(0);
      expect(s.healthTracker.getSnapshot("marginalia").recentFailures).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("preserves a fast positive continuation after peer time exceeded the requested wait", async () => {
    const s = setup();
    s.bing.execute.mockImplementation(async () => {
      await sleep(4000);
      return [];
    });
    const started = performance.now();
    const pending = s.run();
    await vi.advanceTimersByTimeAsync(10000);
    expect((await pending)[0]?.source).toBe("marginalia");
    expect(s.calls.find((c) => c.kind === "continuation")?.at).toBe(started + 4200);
    expect(s.attempts.at(-1)).toMatchObject({ status: "ok", resumed: true, durationMs: 100 });
  });

  it("keeps a repeated wait after resumption a genuine challenge, never a cached empty", async () => {
    const s = setup({ html: wait(1) });
    s.bing.execute.mockResolvedValue([]);
    const pending = s.run();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toEqual([]);
    expect(s.attempts.at(-1)).toMatchObject({
      status: "error",
      resumed: true,
      error: "marginalia served a bot-check page",
    });
    expect(s.healthTracker.getSnapshot("marginalia").state).toBe("open");
    expect(s.marginalia.hasCachedEmpty?.("fixture", locale)).toBe(false);
    expect(s.calls.filter((c) => c.kind === "continuation")).toHaveLength(1);
  });

  it("does not reset the remaining continuation budget after a slow peer", async () => {
    const s = setup({ continuationMs: 1000 });
    s.bing.execute.mockImplementation(async () => {
      await sleep(4000);
      return [];
    });
    const started = performance.now();
    const pending = s.run();
    await vi.advanceTimersByTimeAsync(10000);
    expect(await pending).toEqual([]);
    expect(s.calls.find((c) => c.kind === "continuation")?.at).toBe(started + 4200);
    expect(s.attempts.at(-1)).toMatchObject({ status: "error", resumed: true, durationMs: 300 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("advertises deferred/resumed metadata in the serialized MCP schema", async () => {
    const s = setup();
    s.bing.execute.mockResolvedValue([]);
    const pending = s.run();
    await vi.advanceTimersByTimeAsync(5000);
    const results = await pending;
    const validate = new AjvJsonSchemaValidator().getValidator(JSON.parse(JSON.stringify(WEB_SEARCH_OUTPUT_SCHEMA)));
    expect(validate({ query: "fixture", results, providerAttempts: s.attempts }).valid).toBe(true);
    const bad = [
      { provider: "marginalia", status: "deferred", resultCount: 0, durationMs: 1, requestedWaitMs: "private" },
    ];
    expect(validate({ query: "fixture", providerAttempts: bad }).valid).toBe(false);
  });

  it("does not label a wait handoff as an empty-provider recovery in benchmark outcomes", async () => {
    const s = setup();
    const pending = runProviderBaseline({
      providers: [s.marginalia, s.bing],
      queries: [{ query: "fixture" }],
      repeats: 1,
      mode: "fallback",
      maxAttempts: 2,
      delayMs: 1500,
    });
    await vi.advanceTimersByTimeAsync(10000);
    const report = await pending;
    expect(report.runs[0]?.outcome).toBe("recovered-deferred");
    expect(report.sli).toMatchObject({
      recoveredDeferredRuns: 1,
      recoveredEmptyRuns: 0,
      completedWithoutProviderError: 1,
    });
  });

  it("paces each logical invocation once and reports continuation segments separately", async () => {
    // Keep this fixture focused on wait/continuation pacing, not the new cross-request preference.
    vi.spyOn(ProviderHealthTracker.prototype, "isChallengeCoolingDown").mockReturnValue(false);
    const s = setup();
    s.bing.execute.mockResolvedValueOnce(result).mockResolvedValue([]);
    const pending = runProviderBaseline({
      providers: [
        {
          name: "duckduckgo",
          execute: async () => {
            throw new ProviderChallengeError("duckduckgo");
          },
        },
        s.marginalia,
        s.bing,
      ],
      queries: [{ query: "warmup" }, { query: "target" }],
      repeats: 1,
      mode: "fallback",
      maxAttempts: 6,
      delayMs: 1500,
    });
    await vi.advanceTimersByTimeAsync(15000);
    const observed = await pending;
    expect(observed.runs[1]).toMatchObject({ durationMs: 3800, pacingMs: 3000, resultCount: 1 });
    expect(observed.attempts.find((a) => a.resumed)).toMatchObject({ phase: "continuation", durationMs: 600 });
    expect(observed.summary.find((s) => s.provider === "marginalia")).toMatchObject({
      deferred: 1,
      resumed: 1,
      ok: 1,
      empty: 0,
      error: 0,
    });
    expect(formatProviderBenchmarkReport(observed.summary, { queries: 2, date: "fixture" })).toContain(
      "marginalia: deferred=1, continuations=1",
    );
  });

  it.each(["empty", "budget"])(
    "reduces a paced q002-style %s chain without changing the resultful denominator",
    async (mode) => {
      vi.spyOn(ProviderHealthTracker.prototype, "isChallengeCoolingDown").mockReturnValue(false);
      const measure = (control: boolean) => {
        const s = setup({ html: empty, continuationMs: mode === "budget" ? 1000 : 100 });
        const marginalia: SearchProvider = control
          ? { name: "marginalia", execute: s.marginalia.execute }
          : s.marginalia;
        const pending = runProviderBaseline({
          providers: [
            {
              name: "duckduckgo",
              execute: async () => {
                throw new ProviderChallengeError("duckduckgo");
              },
            },
            marginalia,
            s.bing,
          ],
          queries: [{ query: "warmup" }, { query: "target" }],
          repeats: 1,
          mode: "fallback",
          maxAttempts: 6,
          delayMs: 1500,
        });
        return pending;
      };
      const treated = measure(false);
      await vi.advanceTimersByTimeAsync(15000);
      const fast = await treated;
      const baseline = measure(true);
      await vi.advanceTimersByTimeAsync(15000);
      const slow = await baseline;
      expect(fast.runs[1]).toMatchObject({ durationMs: 3450, pacingMs: 3000, resultCount: 1 });
      expect(slow.runs[1]).toMatchObject({
        durationMs: mode === "budget" ? 5750 : 5550,
        pacingMs: 3000,
        resultCount: 1,
      });
      expect(fast.sli.resultfulRuns).toBe(2);
      expect(slow.sli.resultfulRuns).toBe(2);
    },
  );

  it("increases a paced first-use q002-style margin while retaining identical fixture results", async () => {
    vi.spyOn(ProviderHealthTracker.prototype, "isChallengeCoolingDown").mockReturnValue(false);
    const measure = (control: boolean) => {
      const s = setup({ waitSeconds: 1, html: empty });
      return runProviderBaseline({
        providers: [
          {
            name: "duckduckgo",
            execute: async () => {
              throw new ProviderChallengeError("duckduckgo");
            },
          },
          control ? { name: "marginalia", execute: s.marginalia.execute } : s.marginalia,
          s.bing,
        ],
        queries: [{ query: "warmup" }, { query: "target" }],
        repeats: 1,
        mode: "fallback",
        maxAttempts: 6,
        delayMs: 1500,
      });
    };
    const pending = measure(false);
    await vi.advanceTimersByTimeAsync(15000);
    const fast = await pending;
    const baseline = measure(true);
    await vi.advanceTimersByTimeAsync(15000);
    const slow = await baseline;
    expect(fast.runs[1]).toMatchObject({ durationMs: 3450, pacingMs: 3000, resultCount: 1 });
    expect(slow.runs[1]).toMatchObject({ durationMs: 4550, pacingMs: 3000, resultCount: 1 });
    expect(fast.sli.resultfulRuns).toBe(slow.sli.resultfulRuns);
    expect(fast.attempts.find((a) => a.queryId === "q002" && a.provider === "marginalia")?.status).toBe("deferred");
    expect(fast.attempts.filter((a) => a.status === "ok").map((a) => a.provider)).toEqual(
      slow.attempts.filter((a) => a.status === "ok").map((a) => a.provider),
    );
  });
});
