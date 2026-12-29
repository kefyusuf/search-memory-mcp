import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderChallengeError, type SearchProvider } from "../providers/base.js";
import { ProviderHealthTracker } from "../providers/health.js";
import { executeProviderSearch, type ProviderAttempt } from "../search/executor.js";
import { runProviderBaseline } from "../eval/provider-benchmark.js";

const locale = { market: "en-US", acceptLanguage: "en-US" };
const result = (source: string) => [
  { title: source, url: `https://${source}.example.org`, snippet: "fixture", source },
];
const challenge = async () => {
  throw new ProviderChallengeError("duckduckgo");
};
const setup = (ddg: SearchProvider["execute"] = challenge, bing?: SearchProvider["execute"]) => {
  const calls: string[] = [];
  const attempts: ProviderAttempt[] = [];
  const provider = (name: string, execute: SearchProvider["execute"]): SearchProvider => ({
    name,
    execute: async (...args) => {
      calls.push(name);
      return execute(...args);
    },
  });
  const providers = [
    provider("duckduckgo", ddg),
    provider("marginalia", async () => result("marginalia")),
    provider("bing", bing ?? (async () => result("bing"))),
  ];
  const healthTracker = new ProviderHealthTracker();
  const run = (extra: Partial<Parameters<typeof executeProviderSearch>[0]> = {}) =>
    executeProviderSearch({
      providers,
      query: "fixture",
      locale,
      healthTracker,
      strategy: "fallback",
      onAttempt: (row) => attempts.push(row),
      ...extra,
    });
  return { providers, calls, attempts, healthTracker, run, provider };
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("DDG challenge cooldown recovery", () => {
  it.each(["generic", "rate-limit", "expired", "absent"])(
    "does not extend the preference to %s DDG state",
    async (state) => {
      const s = setup();
      let now = 0;
      const tracker = new ProviderHealthTracker({ now: () => now, baseBackoffMs: 100 });
      if (state === "generic") for (let i = 0; i < 5; i++) tracker.record("duckduckgo", false);
      else if (state === "rate-limit") tracker.recordRateLimit("duckduckgo", 1000);
      else tracker.recordChallenge("duckduckgo");
      if (state === "expired") now = 100;
      if (state === "absent") s.providers.shift();
      expect(await s.run({ healthTracker: tracker })).toEqual(result("marginalia"));
      expect(s.calls).toEqual(["marginalia"]);
    },
  );

  it("retains cancellation semantics on a later challenge-cooldown request", async () => {
    const s = setup();
    await s.run();
    s.calls.length = 0;
    const controller = new AbortController();
    s.providers[2]!.execute = async () => {
      s.calls.push("bing");
      controller.abort();
      throw new Error("cancelled");
    };
    await expect(s.run({ signal: controller.signal })).rejects.toMatchObject({ code: "cancelled" });
    expect(s.calls).toEqual(["bing"]);
    expect(s.healthTracker.getSnapshot("bing").recentFailures).toBe(0);
  });

  it("adds q002 headroom under identical 1181-ms Marginalia and 503-ms Bing fixtures and existing pacing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const measure = () =>
      runProviderBaseline({
        providers: [
          { name: "duckduckgo", execute: challenge },
          {
            name: "marginalia",
            execute: async () => {
              await sleep(1181);
              throw new Error("controlled first-page failure");
            },
          },
          {
            name: "bing",
            execute: async () => {
              await sleep(503);
              return result("bing");
            },
          },
        ],
        queries: [{ query: "warmup" }, { query: "target" }],
        mode: "fallback",
        repeats: 1,
        maxAttempts: 6,
        delayMs: 1500,
      });
    const treated = measure();
    await vi.advanceTimersByTimeAsync(10000);
    const fast = await treated;
    // Disable only the newly persisted preference to reproduce #317 routing.
    vi.spyOn(ProviderHealthTracker.prototype, "isChallengeCoolingDown").mockReturnValue(false);
    const control = measure();
    await vi.advanceTimersByTimeAsync(10000);
    const slow = await control;
    expect(fast.runs[1]).toMatchObject({ durationMs: 2003, pacingMs: 1500, resultCount: 1 });
    expect(slow.runs[1]).toMatchObject({ durationMs: 4684, pacingMs: 3000, resultCount: 1 });
    expect(fast.sli.resultfulRuns).toBe(2);
    expect(slow.sli.resultfulRuns).toBe(2);
    expect(fast.attempts.filter((a) => a.queryId === "q002").map((a) => a.provider)).toEqual(["duckduckgo", "bing"]);
    expect(slow.attempts.filter((a) => a.queryId === "q002").map((a) => a.provider)).toEqual([
      "duckduckgo",
      "marginalia",
      "bing",
    ]);
  });

  it("keeps healthy configured Bing ahead of Marginalia throughout confirmed cooldown without changing caller order or inventing attempts", async () => {
    const s = setup();
    const original = [...s.providers];
    expect(await s.run()).toEqual(result("bing"));
    expect(s.calls).toEqual(["duckduckgo", "bing"]);
    expect(s.attempts.map((x) => [x.provider, x.status])).toEqual([
      ["duckduckgo", "error"],
      ["bing", "ok"],
    ]);
    expect(s.healthTracker.getSnapshot("marginalia").recentAttempts).toBe(0);
    expect(s.providers).toEqual(original);
    s.calls.length = 0;
    expect(await s.run()).toEqual(result("bing"));
    expect(s.calls).toEqual(["bing"]);
  });

  it.each(["empty", "error", "filtered"])(
    "retains Marginalia after Bing %s on a later cooldown request",
    async (outcome) => {
      const s = setup();
      await s.run();
      s.calls.length = 0;
      s.providers[2]!.execute = async () => {
        s.calls.push("bing");
        if (outcome === "error") throw new Error("controlled outage");
        return outcome === "empty" ? [] : result("bing");
      };
      expect(
        await s.run({
          resultFilter: (rows) => (outcome === "filtered" ? rows.filter((r) => r.source !== "bing") : rows),
        }),
      ).toEqual(result("marginalia"));
      expect(s.calls).toEqual(["bing", "marginalia"]);
    },
  );

  it.each(["empty", "error", "filtered"])("retains Marginalia recovery after Bing %s", async (outcome) => {
    const s = setup(challenge, async () => {
      if (outcome === "error") throw new Error("fixture outage");
      return outcome === "empty" ? [] : result("bing");
    });
    expect(
      await s.run({
        resultFilter: (results) => (outcome === "filtered" ? results.filter((x) => x.source !== "bing") : results),
      }),
    ).toEqual(result("marginalia"));
    expect(s.calls).toEqual(["duckduckgo", "bing", "marginalia"]);
    expect(s.attempts.map((x) => x.provider)).toEqual(s.calls);
  });

  it.each(["empty", "error", "message", "positive"])("does not promote for ordinary DDG %s", async (outcome) => {
    const s = setup(async () => {
      if (outcome === "error") throw new Error("outage");
      if (outcome === "message") throw new Error("duckduckgo returned a challenge page");
      return outcome === "positive" ? result("duckduckgo") : [];
    });
    expect(await s.run()).toEqual(result(outcome === "positive" ? "duckduckgo" : "marginalia"));
    expect(s.calls).toEqual(outcome === "positive" ? ["duckduckgo"] : ["duckduckgo", "marginalia"]);
  });

  it.each(["absent", "open", "half-open"])("does not promote %s Bing", async (state) => {
    const s = setup();
    if (state === "absent") s.providers.pop();
    else {
      let now = 0;
      const tracker = new ProviderHealthTracker({ now: () => now, baseBackoffMs: 100, random: () => 0.5 });
      tracker.recordChallenge("bing");
      if (state === "half-open") now = 100;
      await s.run({ healthTracker: tracker });
      expect(s.calls).toEqual(["duckduckgo", "marginalia"]);
      return;
    }
    await s.run();
    expect(s.calls).toEqual(["duckduckgo", "marginalia"]);
  });

  it("keeps cheap exact-empty reporting before Bing instead of silently omitting it", async () => {
    const s = setup();
    s.providers[1]!.hasCachedEmpty = () => true;
    expect(await s.run()).toEqual(result("bing"));
    expect(s.calls).toEqual(["duckduckgo", "bing"]);
    expect(s.attempts.map((x) => [x.provider, x.status, x.cachedEmpty])).toEqual([
      ["duckduckgo", "error", undefined],
      ["marginalia", "empty", true],
      ["bing", "ok", undefined],
    ]);
  });

  it("preserves other providers' relative order and existing Marginalia half-open recovery", async () => {
    const s = setup(challenge, async () => []);
    s.providers.splice(
      2,
      0,
      s.provider("custom", async () => []),
    );
    expect(await s.run()).toEqual(result("marginalia"));
    expect(s.calls).toEqual(["duckduckgo", "custom", "bing", "marginalia"]);
    const other = setup(challenge, async () => []);
    let now = 0;
    const tracker = new ProviderHealthTracker({ now: () => now, baseBackoffMs: 100 });
    tracker.recordChallenge("marginalia");
    now = 100;
    expect(await other.run({ healthTracker: tracker })).toEqual(result("marginalia"));
    expect(other.calls).toEqual(["duckduckgo", "bing", "marginalia"]);
    expect(tracker.getSnapshot("marginalia").state).toBe("closed");
  });

  it("keeps an already-open Marginalia backoff record before Bing instead of omitting cheap local admission", async () => {
    const s = setup();
    s.healthTracker.recordChallenge("marginalia");
    expect(await s.run()).toEqual(result("bing"));
    expect(s.attempts.map((x) => [x.provider, x.status])).toEqual([
      ["duckduckgo", "error"],
      ["marginalia", "backoff"],
      ["bing", "ok"],
    ]);
    expect(s.calls).toEqual(["duckduckgo", "bing"]);
  });

  it("does not alter aggregate results or dispatch coverage", async () => {
    const s = setup();
    const results = await s.run({ strategy: "aggregate" });
    expect(new Set(results.map((x) => x.source))).toEqual(new Set(["marginalia", "bing"]));
    expect(s.calls).toEqual(["duckduckgo", "marginalia", "bing"]);
  });

  it("does not infer DDG challenge from another provider or add absent providers", async () => {
    const s = setup();
    s.providers[0]!.name = "custom";
    expect(await s.run()).toEqual(result("marginalia"));
    expect(s.attempts.map((x) => x.provider)).toEqual(["custom", "marginalia"]);
    const noMarginalia = setup();
    noMarginalia.providers.splice(1, 1);
    expect(await noMarginalia.run()).toEqual(result("bing"));
    expect(noMarginalia.calls).toEqual(["duckduckgo", "bing"]);
  });

  it("stops before deferred Marginalia when the caller cancels during Bing and does not penalize Bing health", async () => {
    const controller = new AbortController();
    const s = setup(challenge, async () => {
      controller.abort();
      throw new Error("cancelled fixture");
    });
    await expect(s.run({ signal: controller.signal })).rejects.toMatchObject({ code: "cancelled" });
    expect(s.calls).toEqual(["duckduckgo", "bing"]);
    expect(s.healthTracker.getSnapshot("bing").recentFailures).toBe(0);
    expect(s.healthTracker.getSnapshot("marginalia").recentAttempts).toBe(0);
  });

  it("isolates route effect under identical provider latency and pacing with an explicit signal-stripped control", async () => {
    vi.useFakeTimers();
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const measure = (typed: boolean) =>
      runProviderBaseline({
        providers: [
          {
            name: "duckduckgo",
            execute: async () => {
              await sleep(500);
              const error = new ProviderChallengeError("duckduckgo");
              throw typed ? error : new Error(error.message);
            },
          },
          {
            name: "marginalia",
            execute: async () => {
              await sleep(2500);
              throw new Error("fixture budget failure");
            },
          },
          {
            name: "bing",
            execute: async () => {
              await sleep(300);
              return result("bing");
            },
          },
        ],
        queries: [{ query: "fixture" }],
        repeats: 1,
        mode: "fallback",
        maxAttempts: 3,
        delayMs: 1500,
      });
    const treatment = measure(true);
    await vi.advanceTimersByTimeAsync(10000);
    const fast = await treatment;
    const control = measure(false);
    await vi.advanceTimersByTimeAsync(10000);
    const slow = await control;
    expect(fast.runs[0]).toMatchObject({ durationMs: 2300, pacingMs: 1500, resultCount: 1 });
    expect(slow.runs[0]).toMatchObject({ durationMs: 6300, pacingMs: 3000, resultCount: 1 });
    expect(fast.attempts.map((x) => x.provider)).toEqual(["duckduckgo", "bing"]);
    expect(slow.attempts.map((x) => x.provider)).toEqual(["duckduckgo", "marginalia", "bing"]);
  });
});
it.each([1499, 1500, 4695])("preserves recovery after a %i ms DDG error", async (ms) => {
  vi.useFakeTimers();
  const s = setup(
    async () => {
      vi.advanceTimersByTime(ms);
      throw new Error("slow");
    },
    async () => [],
  );
  expect(await s.run()).toEqual(result("marginalia"));
  expect(s.calls).toEqual(ms < 1500 ? ["duckduckgo", "marginalia"] : ["duckduckgo", "bing", "marginalia"]);
  expect(s.healthTracker.isChallengeCoolingDown("duckduckgo")).toBe(false);
});
it("skips the initial wait page after DDG overruns its fetch budget", async () => {
  vi.useFakeTimers();
  const s = setup(async () => {
    vi.advanceTimersByTime(4695);
    throw new Error("slow");
  });
  expect(await s.run()).toEqual(result("bing"));
  expect(s.calls).toEqual(["duckduckgo", "bing"]);
});
