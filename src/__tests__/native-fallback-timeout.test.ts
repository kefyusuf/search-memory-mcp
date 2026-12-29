import { afterEach, expect, it, vi } from "vitest";
import { buildProviders } from "../providers/registry.js";
import { runProviderBaseline } from "../eval/provider-benchmark.js";
const transport = vi.hoisted(() => vi.fn());
vi.mock("../security/guarded-fetch.js", () => ({ guardedHttpFetch: transport }));
afterEach(() => transport.mockReset());
it.each(["duckduckgo", "bing"])(
  "native %s timeout releases the stalled request before recovery",
  async (name) => {
    const trace: string[] = [];
    if (name === "bing")
      transport.mockResolvedValueOnce(
        new Response('<ol id="b_results"><li class="b_no">There are no results.</li></ol>'),
      );
    transport.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener(
            "abort",
            () => {
              trace.push(init.signal?.reason.name);
              reject(init.signal?.reason);
            },
            { once: true },
          );
        }),
    );
    transport.mockImplementationOnce(async () => {
      trace.push("recovered");
      if (name === "duckduckgo")
        return new Response(
          '<ol id="b_results"><li class="b_algo"><h2><a href="https://example.org/">Recovery</a></h2></li></ol>',
        );
      return new Response(
        '<main><div class="border"><h2><a href="https://independent.example/">Fixture</a></h2><p class="mt-2">text</p></div></main>',
      );
    });
    const report = await runProviderBaseline({
      providers: buildProviders(name === "bing" ? ["bing", "marginalia"] : ["duckduckgo", "marginalia", "bing"]),
      queries: [{ query: "controlled", locale: "en" }],
      mode: "fallback",
      repeats: 1,
      maxAttempts: 6,
      delayMs: 0,
    });
    expect(trace).toEqual(["TimeoutError", "recovered"]);
    expect(report.attempts.map((a) => [a.provider, a.status])).toEqual([
      [name, "error"],
      [name === "duckduckgo" ? "bing" : "marginalia", "ok"],
    ]);
    expect(report.runs[0]?.resultCount).toBe(1);
  },
  10000,
);
