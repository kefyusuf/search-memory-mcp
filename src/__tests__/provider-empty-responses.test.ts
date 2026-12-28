import { beforeEach, describe, expect, it, vi } from "vitest";
import { searchDDG } from "../providers/duckduckgo.js";
import { searchBing } from "../providers/bing.js";
import { executeProviderSearch } from "../search/executor.js";
import { ProviderHealthTracker } from "../providers/health.js";
import { runProviderBaseline } from "../eval/provider-benchmark.js";

const { guardedFetchMock } = vi.hoisted(() => ({ guardedFetchMock: vi.fn() }));
vi.mock("../security/guarded-fetch.js", () => ({ guardedHttpFetch: guardedFetchMock }));
const locale = { acceptLanguage: "en-US", market: "en-US" };
const challenge =
  '<html><body><form id="challenge-form" action="//duckduckgo.com/anomaly.js"><div class="anomaly-modal__modal">Synthetic verification</div></form></body></html>';
const bingResult =
  '<ol id="b_results"><li class="b_algo"><h2><a href="https://example.org">Synthetic result about challenge and captcha APIs</a></h2><div class="b_caption"><p>Documentation</p></div></li></ol>';

beforeEach(() => {
  guardedFetchMock.mockReset();
});

describe("HTML provider outcome classification", () => {
  it.each([200, 202])("reports the observed DuckDuckGo verification form as an error for HTTP %d", async (status) => {
    guardedFetchMock.mockResolvedValue(new Response(challenge, { status }));
    await expect(searchDDG("synthetic", locale)).rejects.toThrow("duckduckgo returned a challenge page");
  });

  it.each([searchDDG, searchBing])(
    "does not silently accept blank or unknown markup as a valid empty response",
    async (search) => {
      guardedFetchMock.mockResolvedValue(
        new Response('<html><body><main data-layout="changed">Synthetic unknown page</main></body></html>'),
      );
      await expect(search("synthetic", locale)).rejects.toThrow("unrecognized response");
    },
  );

  it("retains explicit Bing no-result responses without treating script keywords as an active challenge", async () => {
    guardedFetchMock.mockImplementation(
      async () =>
        new Response(
          '<ol id="b_results"><li class="b_no">There are no results. Try different keywords.</li></ol><script>const asset="turnstile captcha challenge";</script>',
        ),
    );
    await expect(searchBing("synthetic", locale)).resolves.toEqual([]);
    expect(guardedFetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not call an unfamiliar Bing interstitial in a no-result container an empty search", async () => {
    guardedFetchMock.mockResolvedValue(
      new Response('<ol id="b_results"><li class="b_no">Synthetic verification step</li></ol>'),
    );
    await expect(searchBing("synthetic", locale)).rejects.toThrow("unrecognized response");
  });

  it("does not let ordinary-looking result links hide an active verification form", async () => {
    guardedFetchMock.mockResolvedValue(
      new Response(`${challenge}<a class="result-link" href="https://example.org">Synthetic link</a>`),
    );
    await expect(searchDDG("synthetic", locale)).rejects.toThrow("challenge page");
  });

  it("keeps ordinary results whose titles mention captcha or challenge", async () => {
    guardedFetchMock.mockResolvedValue(new Response(`${bingResult}<div id="b_captcha" hidden></div>`));
    await expect(searchBing("synthetic", locale)).resolves.toHaveLength(1);
    guardedFetchMock.mockResolvedValue(
      new Response('<a class="result-link" href="https://example.org">Challenge API documentation</a>'),
    );
    await expect(searchDDG("synthetic", locale)).resolves.toHaveLength(1);
  });

  it("accepts explicit DuckDuckGo empty markers and a minimal no-results response", async () => {
    for (const body of ['<div class="no-results">No results found</div>', "<html><body>No results</body></html>"]) {
      guardedFetchMock.mockResolvedValue(new Response(body));
      await expect(searchDDG("synthetic", locale)).resolves.toEqual([]);
    }
  });

  it("keeps existing fallback recovery and redacts the challenge into a categorical benchmark error", async () => {
    guardedFetchMock.mockImplementation(
      async (url: string) => new Response(String(url).includes("duckduckgo") ? challenge : bingResult),
    );
    const report = await runProviderBaseline({
      providers: [
        { name: "duckduckgo", execute: searchDDG },
        { name: "bing", execute: searchBing },
      ],
      queries: [{ query: "synthetic" }],
      mode: "fallback",
      repeats: 1,
      maxAttempts: 2,
      delayMs: 0,
    });
    expect(report.attempts.map((row) => row.status)).toEqual(["error", "ok"]);
    expect(report.attempts[0]?.error).toBe("challenge");
    expect(report.runs[0]?.outcome).toBe("recovered-error");
  });

  it("feeds detected blocks into the existing cooldown rather than counting them as empty", async () => {
    guardedFetchMock.mockImplementation(async () => new Response(challenge));
    const healthTracker = new ProviderHealthTracker();
    const statuses: string[] = [];
    for (let i = 0; i < 6; i++)
      await executeProviderSearch({
        providers: [{ name: "duckduckgo", execute: searchDDG }],
        query: "synthetic",
        locale,
        strategy: "fallback",
        healthTracker,
        onAttempt: (row) => statuses.push(row.status),
      });
    expect(statuses).toEqual(["error", "backoff", "backoff", "backoff", "backoff", "backoff"]);
    expect(guardedFetchMock).toHaveBeenCalledTimes(1);
  });

  it("recognizes an explicit Bing verification form without using incidental keywords", async () => {
    guardedFetchMock.mockResolvedValue(
      new Response('<form action="/turing/captcha/verify">Synthetic verification</form>'),
    );
    await expect(searchBing("synthetic", locale)).rejects.toThrow("challenge page");
  });

  it("exports unrecognized markup as a separate benchmark category", async () => {
    guardedFetchMock.mockImplementation(async () => new Response("<html><body>Unknown layout</body></html>"));
    const report = await runProviderBaseline({
      providers: [{ name: "bing", execute: searchBing }],
      queries: [{ query: "synthetic" }],
      mode: "isolated",
      repeats: 1,
      maxAttempts: 1,
      delayMs: 0,
    });
    expect(report.attempts[0]?.error).toBe("unrecognized-response");
    expect(report.runs[0]?.outcome).toBe("error");
  });
});
