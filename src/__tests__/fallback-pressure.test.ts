import { promises as dns } from "node:dns";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runProviderBaseline } from "../eval/provider-benchmark.js";
import { ProviderHealthTracker } from "../providers/health.js";
import { buildProviders } from "../providers/registry.js";
import { withProviderRequestBudget } from "../providers/request-budget.js";
import { executeProviderSearch } from "../search/executor.js";
import * as guarded from "../security/guarded-fetch.js";
import { fetchSearchHtml } from "../providers/shared.js";

const transport = vi.hoisted(() => vi.fn());
vi.mock("undici", async (original) => ({ ...(await original<typeof import("undici")>()), fetch: transport }));
const bingHit = '<ol id="b_results"><li class="b_algo"><h2><a href="https://example.org/">Fixture</a></h2></li></ol>';
const marginaliaHit =
  '<main><div class="border"><h2><a href="https://independent.example/">Fixture</a></h2><p class="mt-2">Text</p></div></main>';
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const bing = "www.bing.com";
const peer = "marginalia-search.com";
const ddg = "lite.duckduckgo.com";
const names = ["duckduckgo", "marginalia", "bing"];
const locale = { market: "en-US", acceptLanguage: "en-US" };

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const c = new AbortController();
    setTimeout(() => c.abort(new DOMException("timed out", "TimeoutError")), ms);
    return c.signal;
  });
  vi.spyOn(guarded, "guardedHttpFetch").mockImplementation(guarded.createGuardedHttpFetcher());
  vi.spyOn(dns, "resolve6").mockResolvedValue([] as never);
});
afterEach(async () => {
  await guarded.closeGuardedHttpAgents();
  vi.restoreAllMocks();
  vi.useRealTimers();
  transport.mockReset();
});

type Scenario = {
  peerDnsMs?: number;
  bingDnsMs?: number;
  bingMs?: number;
  peerMs?: number;
  delayMs?: number;
  advanceMs?: number;
  addresses?: string[];
  healthTracker?: ProviderHealthTracker;
  providers?: ReturnType<typeof buildProviders>;
};
function fixture({
  peerDnsMs = 1200,
  bingDnsMs = 50,
  bingMs = 6353,
  peerMs = 100,
  addresses = ["93.184.216.34"],
}: Scenario) {
  const start = performance.now();
  const lookups: number[] = [];
  const sent: string[] = [];
  vi.spyOn(dns, "resolve4").mockImplementation((host) => {
    if (host === peer) lookups.push(performance.now() - start);
    return sleep(host === bing ? bingDnsMs : host === ddg ? 1200 : peerDnsMs).then(() =>
      host === peer ? addresses : ["93.184.216.34"],
    ) as never;
  });
  transport.mockImplementation((url: string, { signal }: RequestInit) => {
    const host = new URL(url).hostname;
    sent.push(host);
    if (host !== bing && host !== peer) throw new Error("unexpected HTTP target");
    return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(
        () => resolve(new Response(host === bing ? bingHit : marginaliaHit)),
        host === bing ? bingMs : peerMs,
      );
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(signal.reason);
        },
        { once: true },
      );
    });
  });
  return { lookups, sent };
}

async function run(scenario: Scenario = {}) {
  const history = fixture(scenario);
  const pending = withProviderRequestBudget(4, () =>
    runProviderBaseline({
      healthTracker: scenario.healthTracker ?? new ProviderHealthTracker(),
      providers: scenario.providers ?? buildProviders(names),
      queries: [{ query: "controlled", locale: "en" }],
      mode: "fallback",
      repeats: 1,
      maxAttempts: 4,
      delayMs: scenario.delayMs ?? 0,
    }),
  );
  await vi.advanceTimersByTimeAsync(scenario.advanceMs ?? 24000);
  const { result, network } = await pending;
  const r = result.runs[0]!;
  const winner = result.attempts.find((a) => a.status === "ok")?.provider;
  const phases = (provider: string) => result.attempts.find((a) => a.provider === provider)?.phaseTimings;
  expect(network).toMatchObject({ peakConcurrency: 1, rejected: 0 });
  return {
    ...history,
    order: result.attempts.map((a) => a.provider),
    ms: r.durationMs,
    hits: r.resultCount,
    winner,
    timeouts: result.attempts.reduce((n, a) => n + (a.phaseTimings?.validationTimeouts ?? 0), 0),
    network,
    primary: phases("bing"),
    backup: phases("marginalia"),
  };
}

it.each([50, 1192])(
  "covers slow paired DNS with %i ms of Bing validation and a stalled connection",
  async (bingDnsMs) => {
    const r = await run({ bingDnsMs });
    expect(r).toMatchObject({
      ms: 4500,
      hits: 1,
      winner: "marginalia",
      timeouts: 1,
      lookups: [3000],
      sent: [bing, peer],
    });
    expect(r.network.requests).toBe(3);
    expect(r.primary).toMatchObject({ fallbackDnsStarts: 1, dns4Ms: bingDnsMs });
    expect(r.backup).toMatchObject({ fallbackDnsUses: 1, urlValidationMs: 0 });
    expect(r.ms).toBeLessThan(5000);
  },
);

it.each([
  [50, 100, 1150, 0],
  [3000, 100, 4100, 0],
  [50, 3000, 4050, 1],
])("retains Bing after %i ms DNS and %i ms to headers", async (bingDnsMs, bingMs, ms, starts) => {
  const r = await run({ bingDnsMs, bingMs });
  expect(r).toMatchObject({ ms, hits: 1, winner: "bing", sent: [bing] });
  expect(r.lookups).toHaveLength(starts);
  expect(r.primary?.fallbackDnsStarts ?? 0).toBe(starts);
  expect(r.network.requests).toBe(2);
});

it.each([[], ["93.184.216.34", "127.0.0.1"]])(
  "blocks a denied precheck without repeating DNS or opening a socket",
  async (...addresses) => {
    const r = await run({ addresses });
    expect(r).toMatchObject({ hits: 0, timeouts: 1, lookups: [3000], sent: [bing] });
    expect(r.network.failures).toBe(3);
  },
);

it("joins an outstanding check once and retains the one-second foreground limit", async () => {
  const r = await run({ peerDnsMs: 3000 });
  expect(r).toMatchObject({ ms: 5400, hits: 0, timeouts: 2, lookups: [3000], sent: [bing] });
  expect(r.backup).toMatchObject({ fallbackDnsUses: 1, validationTimeouts: 1, urlValidationMs: 1000 });
});

it.each([3200, 4300])("never warms an unused origin after client cancellation at %i ms", async (at) => {
  const { sent, lookups } = fixture({});
  const caller = new AbortController();
  const pending = executeProviderSearch({
    query: "controlled",
    locale,
    signal: caller.signal,
    healthTracker: new ProviderHealthTracker(),
    providers: buildProviders(names),
    strategy: "fallback",
  }).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(at);
  caller.abort();
  await vi.advanceTimersByTimeAsync(2000);
  expect(await pending).toMatchObject({ message: "cancelled" });
  expect(sent).toEqual([bing]);
  expect(lookups).toEqual([3000]);
  const check = fetchSearchHtml("marginalia", "https://marginalia-search.com/search", locale).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(1300);
  expect(await check).toBeInstanceOf(guarded.ProviderValidationTimeoutError);
  expect(lookups).toEqual([3000, at + 2000]);
  expect(sent).toEqual([bing]);
});

function bothDue() {
  const tracker = new ProviderHealthTracker();
  for (let i = 0; i < 5; i++) tracker.record("duckduckgo", false);
  tracker.recordChallenge("marginalia");
  vi.advanceTimersByTime(125000);
  return tracker;
}

it("recovers under five seconds when Bing stalls with two due probes after a resolver outage", async () => {
  const healthTracker = bothDue();
  const r = await run({ peerDnsMs: 30, healthTracker });
  expect(r).toMatchObject({ ms: 130, hits: 1, winner: "marginalia", sent: [peer] });
  expect(healthTracker.getSnapshot("duckduckgo").state).toBe("half-open");
  expect(healthTracker.getSnapshot("marginalia").state).toBe("closed");
  expect(r.ms).toBeLessThan(5000);
});

it("preserves the established recovery budget after an earlier priority failure", async () => {
  const healthTracker = new ProviderHealthTracker();
  healthTracker.recordChallenge("duckduckgo");
  const failed = healthTracker.trialFailureHandler("duckduckgo", "marginalia");
  healthTracker.recordChallenge("marginalia");
  failed();
  vi.advanceTimersByTime(125000);
  const r = await run({ healthTracker, peerDnsMs: 30, peerMs: 1200 });
  expect(r).toMatchObject({ ms: 1230, hits: 1, winner: "marginalia", sent: [peer] });
});

it("bounds the probe and retains the only remaining slow Bing result", async () => {
  const r = await run({ peerDnsMs: 30, peerMs: 3000, healthTracker: bothDue() });
  expect(r).toMatchObject({ ms: 7303, hits: 1, winner: "bing", sent: [peer, bing] });
});
it.each(["absent", "cooling", "in flight", "DDG in flight", "rate limit", "custom", "trailing peer"])(
  "leaves sole Bing intact with a peer %s",
  async (kind) => {
    const healthTracker = bothDue();
    const providers = buildProviders(kind === "absent" ? ["duckduckgo", "bing"] : names);
    if (kind === "cooling") healthTracker.recordChallenge("marginalia");
    if (kind === "DDG in flight") expect(healthTracker.tryAcquire("duckduckgo")).toBe(true);
    if (kind === "in flight") expect(healthTracker.tryAcquire("marginalia")).toBe(true);
    if (kind === "rate limit") {
      healthTracker.recordRateLimit("marginalia", 1000);
      vi.advanceTimersByTime(1000);
    }
    if (kind === "trailing peer") providers.push({ name: "custom", execute: async () => [] });
    if (kind === "custom") providers.splice(2, 0, { name: "custom", execute: async () => [] });
    const r = await run({ healthTracker, providers });
    expect(r).toMatchObject({ ms: 6403, hits: 1, winner: "bing", sent: [bing], lookups: [] });
  },
);

function repeatedPressure() {
  const t = new ProviderHealthTracker();
  for (const name of names) t.record(name, false);
  return t;
}

it.each([
  ["fast", ["93.184.216.34"], 400],
  ["slow but public", ["93.184.216.34"], 1200],
  ["just below the normal limit", ["93.184.216.34"], 999],
  ["unresolved", [], 1200],
  ["mixed", ["93.184.216.34", "127.0.0.1"], 1200],
  ["pending", ["93.184.216.34"], 1800],
] as const)("keeps a late Bing result if the backup is %s", async (_kind, addresses, peerDnsMs) => {
  const r = await run({ addresses: [...addresses], peerDnsMs, bingMs: 3250, healthTracker: repeatedPressure() });
  expect(r).toMatchObject({ hits: 1, winner: "bing", ms: 4300, lookups: [3000], sent: [bing] });
});

it("preserves a late first Bing success without a prior failure", async () => {
  const r = await run({ peerDnsMs: 100, bingMs: 3250 });
  expect(r).toMatchObject({ hits: 1, winner: "bing", ms: 4300, lookups: [3000], sent: [bing] });
});

async function pressurePair(advanceMs = 11500) {
  const shared = { healthTracker: new ProviderHealthTracker(), providers: buildProviders(names) };
  const first = await run({ ...shared, peerDnsMs: 3000, advanceMs });
  expect(first).toMatchObject({ hits: 0, ms: 5400, timeouts: 2 });
  return shared;
}

it("defers DDG once after two observed DNS timeouts and keeps a fresh check for Marginalia", async () => {
  const shared = await pressurePair();
  const next = await run({ ...shared, peerMs: 750, advanceMs: 6000 });
  expect(next).toMatchObject({
    hits: 1,
    ms: 4150,
    winner: "marginalia",
    order: ["bing", "marginalia"],
    lookups: [2000],
    primary: { fallbackDnsStarts: 1, ddgDnsDeferrals: 1, extendedValidationReuseHits: 1 },
    backup: { fallbackDnsUses: 1 },
  });
  expect((await run({ ...shared, bingMs: 100 })).order[0]).toBe("duckduckgo");
});

it("keeps the original Bing budget and retains DDG as the final recovery source", async () => {
  const shared = await pressurePair();
  const next = await run({ ...shared, peerDnsMs: 3000 });
  expect(next).toMatchObject({
    hits: 0,
    ms: 5400,
    timeouts: 2,
    order: ["bing", "marginalia", "duckduckgo"],
    primary: { connectAndHeadersMs: 3400, ddgDnsDeferrals: 1 },
    network: { requests: 3 },
  });
});

it("preserves a late Bing result even after paired timeouts and a second slow public backup check", async () => {
  const shared = await pressurePair();
  const next = await run({ ...shared, bingMs: 3250 });
  expect(next).toMatchObject({ hits: 1, ms: 3250, timeouts: 0, order: ["bing"], sent: [bing], lookups: [2000] });
});

it.each([9999, 10000])("expires the paired DNS signal after %i ms", async (gap) => {
  const shared = await pressurePair(5400 + gap);
  const next = await run({ ...shared, bingMs: 100 });
  expect(next.order[0]).toBe(gap < 10000 ? "bing" : "duckduckgo");
});

function search(healthTracker: ProviderHealthTracker, query = "controlled") {
  return executeProviderSearch({
    query,
    locale,
    providers: buildProviders(names),
    healthTracker,
    strategy: "fallback",
  });
}

it("keeps mixed IPv6 denials local to the search that observed them", async () => {
  const { lookups, sent } = fixture({});
  let queries = 0;
  vi.mocked(dns.resolve6).mockImplementation(
    (host) => Promise.resolve(host === peer && ++queries === 1 ? ["::1"] : []) as never,
  );
  const both = Promise.all([
    search(new ProviderHealthTracker(), "first"),
    search(new ProviderHealthTracker(), "second"),
  ]);
  await vi.advanceTimersByTimeAsync(5000);
  const results = await both;
  expect(results.map((rows) => rows.length)).toEqual([0, 1]);
  expect(lookups).toEqual([3000, 3000]);
  expect(sent).toEqual([bing, bing, peer]);
});

it("dates a consumed positive check from DNS completion, not the later HTTP request", async () => {
  const { lookups } = fixture({});
  const request = search(new ProviderHealthTracker());
  await vi.advanceTimersByTimeAsync(4500);
  expect(await request).toHaveLength(1);
  const read = () => fetchSearchHtml("marginalia", "https://marginalia-search.com/search", locale);
  await vi.advanceTimersByTimeAsync(9600);
  const warm = read();
  await vi.advanceTimersByTimeAsync(100);
  expect(await warm).toBe(marginaliaHit);
  // Validation completed at 4200 ms. The intervening hit cannot extend it.
  const expired = read().catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(1300);
  expect(await expired).toBeInstanceOf(guarded.ProviderValidationTimeoutError);
  expect(lookups).toEqual([3000, 14200]);
});

it.each([2600, 4050])("respects a new cooldown at %i ms without shortening Bing", async (at) => {
  const healthTracker = repeatedPressure();
  const { lookups, sent } = fixture({ bingMs: 3250 });
  const request = search(healthTracker);
  await vi.advanceTimersByTimeAsync(at);
  healthTracker.recordRateLimit("marginalia", 60000);
  await vi.advanceTimersByTimeAsync(2000);
  expect((await request)[0]?.source).toBe("bing");
  expect(sent).toEqual([bing]);
  expect(lookups).toEqual(at === 2600 ? [] : [3000]);
  expect(healthTracker.getSnapshot("marginalia").backoffRemainingMs).toBe(58000);
});

it("leaves an already streaming body on its normal budget after backup validation", async () => {
  const { sent, lookups } = fixture({});
  transport.mockImplementationOnce(async (url: string, { signal }: RequestInit) => {
    sent.push(new URL(url).hostname);
    await sleep(2900);
    return new Response(
      new ReadableStream({
        async start(controller) {
          await sleep(350);
          if (signal?.aborted) controller.error(signal.reason);
          else {
            controller.enqueue(new TextEncoder().encode(bingHit));
            controller.close();
          }
        },
      }),
    );
  });
  const pending = search(repeatedPressure());
  await vi.advanceTimersByTimeAsync(4300);
  expect((await pending)[0]?.source).toBe("bing");
  expect(lookups).toEqual([3000]);
  expect(sent).toEqual([bing]);
});

it("does not spend Bing's header allowance on benchmark pacing", async () => {
  const r = await run({ healthTracker: repeatedPressure(), delayMs: 1500, bingMs: 1750 });
  expect(r).toMatchObject({ hits: 1, winner: "bing", ms: 4300, sent: [bing], lookups: [] });
});

it("admits a single short probe across concurrent callers and spaces neutral releases", async () => {
  const healthTracker = bothDue();
  const { sent } = fixture({ peerDnsMs: 30, peerMs: 2200, bingMs: 100 });
  const first = search(healthTracker, "first");
  const second = search(healthTracker, "second");
  await vi.advanceTimersByTimeAsync(1050);
  expect((await first)[0]?.source).toBe("bing");
  expect((await second)[0]?.source).toBe("bing");
  expect(sent).toEqual([peer, bing, bing]);
  const third = search(healthTracker, "third");
  await vi.advanceTimersByTimeAsync(100);
  expect((await third)[0]?.source).toBe("bing");
  expect(sent).toEqual([peer, bing, bing, bing]);
  expect(healthTracker.getSnapshot("marginalia")).toMatchObject({
    state: "half-open",
    available: true,
    recentFailures: 1,
  });
});

it("keeps Bing's full allowance and skips speculative DNS after low-yield trials", async () => {
  const providers = buildProviders(names);
  const backup = providers.find((provider) => provider.name === "marginalia")!;
  backup.shouldYieldTrial = () => true;
  const r = await run({ providers, healthTracker: repeatedPressure(), bingMs: 3250 });
  expect(r).toMatchObject({ ms: 4300, hits: 1, winner: "bing", lookups: [], sent: [bing] });
});
