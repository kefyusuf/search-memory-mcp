import { afterEach, expect, it, vi } from "vitest";
import { runProviderBaseline } from "../eval/provider-benchmark.js";
import { buildProviders } from "../providers/registry.js";

const transport = vi.hoisted(() => vi.fn());
vi.mock("../security/guarded-fetch.js", () => ({ guardedHttpFetch: transport }));
const challenge =
  '<form id="challenge-form" action="//duckduckgo.com/anomaly.js"><div class="anomaly-modal__modal">Fixture</div></form>';
const bingEmpty = '<ol id="b_results"><li class="b_no">There are no results.</li></ol>';
const bingHit = '<ol id="b_results"><li class="b_algo"><h2><a href="https://example.org/">Fixture</a></h2></li></ol>';
const marginaliaHit =
  '<main><div class="border"><h2><a href="https://independent.example/">Fixture</a></h2><p class="mt-2">text</p></div></main>';
const wait =
  '<title>Wait A Moment</title><main><span id="countdown" data-tr="1"></span><noscript><a href="/continue?token=fixture">continue</a></noscript></main>';
const noHit =
  '<main>No search results found. Try different search terms, or spelling variations.<h1 class="sr-only">Results</h1></main>';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  transport.mockReset();
});

const scenarios = [
  ["DDG timeout then Marginalia", true, 100, marginaliaHit, 0, 3100, "marginalia"],
  ["DDG timeout and deferred wait then Bing", true, 100, wait, 300, 4900, "bing"],
  ["DDG timeout and slower Bing", true, 100, wait, 600, 5200, "bing"],
  ["retry timeout then direct recovery", false, 100, marginaliaHit, 150, 4700, "marginalia"],
  ["retry timeout below former boundary", false, 200, marginaliaHit, 150, 4800, "marginalia"],
  ["retry timeout then full wait", false, 100, wait, 150, 5800, "marginalia"],
  ["retry timeout then empty", false, 100, noHit, 150, 4700, "none"],
] as const;

it.each(scenarios)("%s", async (_label, slowDdg, marginaliaMs, page, bingMs, total, source) => {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const c = new AbortController();
    setTimeout(() => c.abort(new DOMException("timed out", "TimeoutError")), ms);
    return c.signal;
  });
  let bingCalls = 0;
  const aborted: string[] = [];
  const starts: number[] = [];
  transport.mockImplementation((url: string, init: RequestInit) => {
    const host = new URL(url).hostname;
    const ddg = host.includes("duckduckgo");
    const bing = host.includes("bing");
    const retry = bing && ++bingCalls === 2;
    const continuation = new URL(url).pathname === "/continue";
    const delay = ddg ? (slowDdg ? 4000 : 400) : bing ? (retry ? 4000 : bingMs) : marginaliaMs;
    const body = ddg
      ? challenge
      : bing
        ? slowDdg || retry
          ? bingHit
          : bingEmpty
        : continuation
          ? marginaliaHit
          : page;
    starts.push(performance.now());
    return new Promise<Response>((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        aborted.push(host);
        reject(init.signal?.reason);
      };
      const timer = setTimeout(() => {
        init.signal?.removeEventListener("abort", abort);
        resolve(new Response(body));
      }, delay);
      init.signal?.addEventListener("abort", abort, { once: true });
    });
  });
  const pending = runProviderBaseline({
    providers: buildProviders(["duckduckgo", "marginalia", "bing"]),
    queries: [{ query: "controlled", locale: "en" }],
    mode: "fallback",
    repeats: 1,
    maxAttempts: 10,
    delayMs: 1500,
  });
  await vi.advanceTimersByTimeAsync(12000);
  const { runs, attempts } = await pending;
  expect(aborted).toEqual([slowDdg ? "lite.duckduckgo.com" : "www.bing.com"]);
  expect(attempts.filter((a) => a.error === "timeout").map((a) => a.provider)).toEqual([
    slowDdg ? "duckduckgo" : "bing",
  ]);
  expect(attempts.find((a) => a.status === "ok")?.provider ?? "none").toBe(source);
  expect(runs[0]?.resultCount).toBe(source === "none" ? 0 : 1);
  expect(runs[0]?.durationMs).toBe(total);
  expect(runs[0]?.pacingMs).toBe(slowDdg && page !== wait ? 1500 : 3000);
  if (!slowDdg) {
    expect(attempts.map((a) => a.provider)).toEqual(["duckduckgo", "bing", "marginalia"]);
    expect(attempts[1]).toMatchObject({ durationMs: bingMs + 1050, phaseTimings: { emptyRetries: 1, waitMs: 250 } });
    if (page === wait) expect(starts[4]! - starts[3]!).toBe(marginaliaMs + 1000);
  } else if (page === wait) expect(attempts[1]?.status).toBe("deferred");
});
