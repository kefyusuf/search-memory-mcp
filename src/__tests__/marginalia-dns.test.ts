import { promises as dns } from "node:dns";
import { afterEach, expect, it, vi } from "vitest";
import { runProviderBaseline } from "../eval/provider-benchmark.js";
import { buildProviders } from "../providers/registry.js";
import { withProviderRequestBudget } from "../providers/request-budget.js";
import * as guarded from "../security/guarded-fetch.js";

const transport = vi.hoisted(() => vi.fn());
vi.mock("undici", async (original) => ({ ...(await original<typeof import("undici")>()), fetch: transport }));

const bingHit = '<ol id="b_results"><li class="b_algo"><h2><a href="https://example.org/">Fixture</a></h2></li></ol>';
const bingEmpty = '<ol id="b_results"><li class="b_no">There are no results.</li></ol>';
const marginaliaHit =
  '<main><div class="border"><h2><a href="https://independent.example/">Fixture</a></h2><p class="mt-2">text</p></div></main>';
const waitPage =
  '<title>Wait A Moment</title><main><span id="countdown" data-tr="1"></span><noscript><a href="/continue">continue</a></noscript></main>';
const marginaliaEmpty =
  '<main>No search results found. Try different search terms, or spelling variations.<h1 class="sr-only">Results</h1></main>';

function useVirtualTime() {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const c = new AbortController();
    setTimeout(() => c.abort(new DOMException("timed out", "TimeoutError")), ms);
    return c.signal;
  });
}
afterEach(async () => {
  await guarded.closeGuardedHttpAgents();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const bingDns = { hit: 100, empty: 100, unresolved: 250, slow: 3000 };
const marginaliaDns = { direct: 100, wait: 400, late: 900, timeout: 1200, empty: 100, challenge: 100 };
const bingProfiles = Object.keys(bingDns) as (keyof typeof bingDns)[];
const marginaliaProfiles = Object.keys(marginaliaDns) as (keyof typeof marginaliaDns)[];
type Bing = keyof typeof bingDns | "off";
type Marginalia = keyof typeof marginaliaDns | "off";
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function measure(bing: Bing, marginalia: Marginalia, delayMs: number, waitDnsMs?: number) {
  // Each start owns an empty origin cache and a fresh provider health tracker.
  vi.spyOn(guarded, "guardedHttpFetch").mockImplementation(guarded.createGuardedHttpFetcher());
  const names = ["duckduckgo"];
  const delays = new Map([["lite.duckduckgo.com", 1200]]);
  if (marginalia !== "off") {
    names.push("marginalia");
    delays.set("marginalia-search.com", waitDnsMs ?? marginaliaDns[marginalia]);
  }
  if (bing !== "off") {
    names.push("bing");
    delays.set("www.bing.com", bingDns[bing]);
  }
  vi.spyOn(dns, "resolve6").mockResolvedValue([] as never);
  vi.spyOn(dns, "resolve4").mockImplementation(
    (host) =>
      sleep(delays.get(host)!).then(() =>
        host === "www.bing.com" && bing === "unresolved" ? [] : ["93.184.216.34"],
      ) as never,
  );
  const sent: string[] = [];
  transport.mockImplementation(async (url: string) => {
    const { hostname, pathname } = new URL(url);
    sent.push(hostname);
    await sleep(100);
    if (hostname === "www.bing.com") return new Response(bing === "empty" ? bingEmpty : bingHit);
    if (hostname !== "marginalia-search.com") throw new Error("Unexpected provider");
    if (marginalia === "empty") return new Response(marginaliaEmpty);
    if (marginalia === "challenge" || (pathname === "/search" && (marginalia === "wait" || marginalia === "late")))
      return new Response(waitPage);
    return new Response(marginaliaHit);
  });
  const pending = withProviderRequestBudget(5, () =>
    runProviderBaseline({
      providers: buildProviders(names),
      queries: [{ query: "controlled", locale: "en" }],
      mode: "fallback",
      repeats: 1,
      maxAttempts: 5,
      delayMs,
    }),
  );
  // Complete even the late DNS answers before checking for forbidden dispatch.
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(20000);
  const { result, network } = await pending;
  const run = result.runs[0]!;
  const [first] = result.attempts;
  const b = result.attempts.find((a) => a.provider === "bing");
  const m = result.attempts.find((a) => a.provider === "marginalia");
  const order = ["duckduckgo"];
  if (bing !== "off") order.push("bing");
  if (bing !== "hit" && marginalia !== "off") order.push("marginalia");
  expect(result.attempts.map((a) => a.provider)).toEqual(order);
  expect(first).toMatchObject({ provider: "duckduckgo", status: "error", phaseTimings: { validationTimeouts: 1 } });
  if (vi.isFakeTimers()) expect(first?.durationMs).toBe(1000);
  expect(network.rejected).toBe(0);
  expect(sent).not.toContain("lite.duckduckgo.com");
  if (bing === "unresolved" || (bing === "slow" && marginalia !== "off")) expect(sent).not.toContain("www.bing.com");
  if (bing === "empty") expect(b?.phaseTimings).toMatchObject({ emptyRetries: 1, validationReuseHits: 1 });
  if (m && ["wait", "late", "challenge"].includes(marginalia))
    expect(m.phaseTimings).toMatchObject({ transportAttempts: 2, validationReuseHits: 1 });
  if (marginalia === "timeout" && m) {
    expect(m.phaseTimings?.validationTimeouts).toBe(1);
    expect(sent).not.toContain("marginalia-search.com");
  }
  if (marginalia === "challenge" && m) expect(m.error).toBe("challenge");
  const source = result.attempts.find((a) => a.status === "ok")?.provider ?? "none";
  return {
    bing,
    marginalia,
    bingStatus: b?.status ?? "-",
    bingMs: b?.durationMs ?? 0,
    marginaliaStatus: m?.status ?? "-",
    marginaliaMs: m?.durationMs ?? 0,
    pacingMs: run.pacingMs,
    ms: run.durationMs,
    source,
    results: run.resultCount,
    strict: run.resultCount > 0 && run.durationMs < 5000,
  };
}

it.each([0, 1500])("measures Marginalia recovery with %i ms pacing", async (delayMs) => {
  useVirtualTime();
  const defaults = [];
  for (const bing of bingProfiles) {
    for (const marginalia of marginaliaProfiles) {
      defaults.push(await measure(bing, marginalia, delayMs));
    }
  }
  const rescue = defaults.filter((r) => r.bingStatus !== "ok");
  expect(rescue).toHaveLength(18);
  expect(rescue.filter((r) => r.source === "marginalia")).toHaveLength(9);
  expect(rescue.filter((r) => r.strict)).toHaveLength(delayMs ? 2 : 8);
  expect(defaults.filter((r) => r.source === "bing")).toHaveLength(6);
  const withoutBing = [];
  const withoutMarginalia = [];
  for (const marginalia of marginaliaProfiles) withoutBing.push(await measure("off", marginalia, delayMs));
  for (const bing of bingProfiles) withoutMarginalia.push(await measure(bing, "off", delayMs));
  expect(withoutBing.filter((r) => r.strict)).toHaveLength(3);
  expect(withoutMarginalia.find((r) => r.bing === "slow")).toMatchObject({
    source: "bing",
    ms: 4100 + delayMs,
    strict: delayMs === 0,
  });
  // Count incremental rescues separately from a switch of successful source.
  const alone = new Map(withoutMarginalia.map((r) => [r.bing, r.results]));
  expect(defaults.filter((r) => r.results > 0 && alone.get(r.bing) === 0)).toHaveLength(6);
  expect(defaults.filter((r) => r.results === 0 && alone.get(r.bing) === 1)).toHaveLength(3);
  const rows = [...defaults, ...withoutBing, ...withoutMarginalia];
  const csv = [Object.keys(rows[0]!).join(","), ...rows.map((row) => Object.values(row).join(","))].join("\n");
  await expect(`${csv}\n`).toMatchFileSnapshot(`../../evals/providers/marginalia-dns-${delayMs}.csv`);
});

it.each([699, 700, 701])("requires a result strictly below five seconds with %i ms wait-page DNS", async (dnsMs) => {
  useVirtualTime();
  const row = await measure("slow", "wait", 0, dnsMs);
  expect(row).toMatchObject({ source: "marginalia", ms: 4300 + dnsMs, strict: dnsMs < 700 });
});

// Keep real timer jitter out of CI assertions. The same DNS and HTTP doubles stay installed.
it.runIf(process.env.MARGINALIA_DNS_NATIVE === "1")(
  "native DNS timing sample",
  async () => {
    expect(vi.isFakeTimers()).toBe(false);
    const cases = [
      ["unresolved", "direct"],
      ["empty", "wait"],
      ["slow", "wait"],
      ["slow", "wait", 699],
      ["slow", "late"],
      ["slow", "timeout"],
      ["off", "late"],
      ["slow", "off"],
    ] as const;
    for (let repetition = 1; repetition <= 3; repetition++) {
      for (const [bing, marginalia, dnsMs] of cases) {
        const row = await measure(bing, marginalia, 0, dnsMs);
        console.log(
          "native-dns",
          JSON.stringify({
            repetition,
            ...row,
            dnsMs: dnsMs ?? (marginalia === "off" ? 0 : marginaliaDns[marginalia]),
          }),
        );
        expect(row.source).toBe(marginalia === "timeout" ? "none" : marginalia === "off" ? "bing" : "marginalia");
      }
    }
  },
  180000,
);
