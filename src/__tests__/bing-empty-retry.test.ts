import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { searchBing } from "../providers/bing.js";
import { createProviderTimings, snapshotProviderTimings, withProviderTimings } from "../runtime/provider-timing.js";
import { withProviderRequestBudget } from "../providers/request-budget.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { WEB_SEARCH_OUTPUT_SCHEMA } from "../tools/output-schemas.js";
import { createMarginaliaProvider } from "../providers/marginalia-cache.js";
import { ProviderChallengeError } from "../providers/base.js";
import { ProviderHealthTracker } from "../providers/health.js";
import { runProviderBaseline } from "../eval/provider-benchmark.js";
import { fetchSearchHtml } from "../providers/shared.js";
import { parseBingResults } from "../search-utils.js";
import { assertSearchDocumentOutcome } from "../providers/html-outcome.js";
const transport = vi.hoisted(() => vi.fn());
vi.mock("../security/guarded-fetch.js", () => ({ guardedHttpFetch: transport }));
const locale = { market: "en-US", acceptLanguage: "en-US,en;q=0.9" };
const empty = '<ol id="b_results"><li class="b_no">There are no results.</li></ol>';
const positive = '<ol id="b_results"><li class="b_algo"><h2><a href="https://example.org/">Fixture</a></h2></li></ol>';
beforeEach(() => {
  vi.useFakeTimers();
  transport.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("recovers one clean empty with identical URL/headers and an observable bounded retry", async () => {
  transport.mockResolvedValueOnce(new Response(empty)).mockResolvedValueOnce(new Response(positive));
  const timing = createProviderTimings();
  const pending = withProviderTimings(timing, () => withProviderRequestBudget(2, () => searchBing("fixture", locale)));
  await vi.advanceTimersByTimeAsync(249);
  expect(transport).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  const measured = await pending;
  expect(measured.result).toHaveLength(1);
  expect(measured.network).toMatchObject({ requests: 2, rejected: 0, peakConcurrency: 1 });
  expect(transport).toHaveBeenCalledTimes(2);
  const [url, init] = transport.mock.calls[0]!;
  const [again, second] = transport.mock.calls[1]!;
  expect(again).toBe(url);
  expect(second.headers).toEqual(init.headers);
  expect(snapshotProviderTimings(timing)).toMatchObject({ transportAttempts: 2, emptyRetries: 1, waitMs: 250 });
  const validate = new AjvJsonSchemaValidator().getValidator(JSON.parse(JSON.stringify(WEB_SEARCH_OUTPUT_SCHEMA)));
  const payload = {
    query: "fixture",
    results: measured.result,
    providerAttempts: [
      {
        provider: "bing",
        status: "ok",
        resultCount: 1,
        durationMs: 250,
        phaseTimings: snapshotProviderTimings(timing),
      },
    ],
  };
  expect(validate(payload).valid).toBe(true);
  expect(
    validate({
      ...payload,
      providerAttempts: [{ ...payload.providerAttempts[0], phaseTimings: { transportAttempts: 2, emptyRetries: 0.5 } }],
    }).valid,
  ).toBe(false);
});

it("keeps two genuine empties clean and never issues a third request", async () => {
  transport.mockImplementation(async () => new Response(empty));
  const pending = searchBing("fixture", locale);
  await vi.advanceTimersByTimeAsync(1000);
  expect(await pending).toEqual([]);
  expect(transport).toHaveBeenCalledTimes(2);
});

it.each([
  ["challenge", '<form action="/turing/captcha"></form>', 200],
  ["unknown", "<main>unrecognized fixture</main>", 200],
  ["rate limit", empty, 429],
  ["outage", empty, 503],
])("does not retry %s responses", async (_label, html, status) => {
  transport.mockResolvedValue(
    new Response(html as string, { status: status as number, headers: { "retry-after": "10" } }),
  );
  const observed = searchBing("fixture", locale).catch((e) => e);
  await vi.advanceTimersByTimeAsync(1000);
  expect(await observed).toBeInstanceOf(Error);
  expect(transport).toHaveBeenCalledTimes(1);
});

it("does not retry an otherwise clean 200 empty with any Retry-After hint", async () => {
  transport.mockResolvedValue(new Response(empty, { headers: { "retry-after": "10" } }));
  const pending = searchBing("fixture", locale);
  await vi.advanceTimersByTimeAsync(1000);
  expect(await pending).toEqual([]);
  expect(transport).toHaveBeenCalledTimes(1);
});

it("cancels during retry delay without starting another transport", async () => {
  transport.mockImplementation(async () => new Response(empty));
  const c = new AbortController();
  const observed = searchBing("fixture", locale, c.signal).catch((e) => e);
  await vi.advanceTimersByTimeAsync(100);
  c.abort(new Error("fixture cancellation"));
  await vi.advanceTimersByTimeAsync(1000);
  expect(await observed).toBeInstanceOf(Error);
  expect(transport).toHaveBeenCalledTimes(1);
});

it("retains the actual transport request budget on the extra hop", async () => {
  transport.mockImplementation(async () => new Response(empty));
  const observed = withProviderRequestBudget(1, async () => {
    await expect(searchBing("fixture", locale)).rejects.toThrow("benchmark-network-limit");
  }).catch((e) => e);
  await vi.advanceTimersByTimeAsync(1000);
  const result = await observed;
  expect(result.network).toMatchObject({ requests: 1, rejected: 1 });
  expect(transport).toHaveBeenCalledTimes(1);
});

it("does not grant a fresh fifteen-second budget to the second response", async () => {
  transport
    .mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 14000));
      return new Response(empty);
    })
    .mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 1000));
      return new Response(positive);
    });
  const observed = searchBing("fixture", locale).catch((e) => e);
  await vi.advanceTimersByTimeAsync(16000);
  expect(await observed).toBeInstanceOf(Error);
  expect(transport).toHaveBeenCalledTimes(2);
});

it("does not retry an initial transport failure", async () => {
  transport.mockRejectedValue(new Error("fixture transport failure"));
  const observed = searchBing("fixture", locale).catch((e) => e);
  await vi.advanceTimersByTimeAsync(1000);
  expect(await observed).toBeInstanceOf(Error);
  expect(transport).toHaveBeenCalledTimes(1);
});

it("recovers a paced empty Bing before a pending Marginalia continuation can challenge", async () => {
  // Preserve the pending-wait fixture's route; active cooldown preference has separate integration coverage.
  vi.spyOn(ProviderHealthTracker.prototype, "isChallengeCoolingDown").mockReturnValue(false);
  const measure = (control: boolean) => {
    let targetCalls = 0;
    transport.mockImplementation(async (url: string) => {
      const u = new URL(url);
      if (u.hostname === "marginalia-search.com")
        return new Response(
          '<main><h1>Wait A Moment</h1><span id="countdown" data-tr="1"></span><noscript><a href="/continue?query=fixture">continue</a></noscript></main>',
        );
      return new Response(u.searchParams.get("q") === "warmup" ? positive : ++targetCalls === 1 ? empty : positive);
    });
    const legacy = async (query: string, l: typeof locale, signal?: AbortSignal) => {
      const html = await fetchSearchHtml("bing", `https://www.bing.com/search?q=${encodeURIComponent(query)}`, l, {
        timeoutMs: 15000,
        signal,
      });
      return parseBingResults(html, (doc, count) => assertSearchDocumentOutcome("bing", doc, count));
    };
    return runProviderBaseline({
      providers: [
        {
          name: "duckduckgo",
          execute: async () => {
            throw new ProviderChallengeError("duckduckgo");
          },
        },
        createMarginaliaProvider(),
        { name: "bing", execute: control ? legacy : searchBing },
      ],
      queries: [{ query: "warmup" }, { query: "target" }],
      repeats: 1,
      mode: "fallback",
      maxAttempts: 6,
      delayMs: 1500,
    });
  };
  const fastPending = measure(false);
  await vi.advanceTimersByTimeAsync(15000);
  const fast = await fastPending;
  const slowPending = measure(true);
  await vi.advanceTimersByTimeAsync(15000);
  const slow = await slowPending;
  expect(fast.runs[1]).toMatchObject({ resultCount: 1, durationMs: 3250, pacingMs: 3000 });
  expect(slow.runs[1]).toMatchObject({ resultCount: 0, durationMs: 3000, pacingMs: 3000 });
  expect(fast.sli.resultfulRuns).toBe(2);
  expect(slow.sli.resultfulRuns).toBe(1);
  expect(fast.attempts.some((a) => a.resumed)).toBe(false);
  expect(fast.attempts.find((a) => a.queryId === "q002" && a.provider === "bing")?.phaseTimings).toMatchObject({
    emptyRetries: 1,
    waitMs: 250,
  });
  expect(slow.attempts.some((a) => a.provider === "marginalia" && a.resumed && a.status === "error")).toBe(true);
});
