import { afterEach, beforeEach, vi } from "vitest";
import { ProviderHealthTracker } from "../providers/health.js";
import { buildProviders } from "../providers/registry.js";
import { executeProviderSearch, type ProviderAttempt } from "../search/executor.js";
import { guardedHttpFetch } from "../security/guarded-fetch.js";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../security/guarded-fetch.js", () => ({ guardedHttpFetch: fetchMock }));
export const transport = fetchMock;
export const locale = { market: "en-US", acceptLanguage: "en-US,en;q=0.9" };
export const direct = '<main><h2><a href="https://independent.example/">Fixture</a></h2></main>';
export const empty =
  '<main>No search results found. Try different search terms, or spelling variations.<h1 class="sr-only">Results</h1></main>';
export const wait = (seconds: number) =>
  `<title>Wait A Moment</title><main><span id="countdown" data-tr="${seconds}"></span><noscript><a href="/continue">continue</a></noscript></main>`;
export const hit =
  '<ol id="b_results"><li class="b_algo"><h2><a href="https://bing.example/">Fixture</a></h2></li></ol>';
export const bingEmpty = '<ol id="b_results"><li class="b_no">There are no results.</li></ol>';
const challenge = '<form id="challenge-form" action="/anomaly.js">Verification</form>';
export const delay = (ms: number, signal?: AbortSignal) =>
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
  if (guardedHttpFetch !== transport) throw new Error("Missing offline provider fixture");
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

export function fixture({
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
