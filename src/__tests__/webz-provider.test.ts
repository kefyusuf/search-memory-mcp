import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildProviders, isProviderConfigurable } from "../providers/registry.js";
import { searchWebz } from "../providers/webz.js";
import { ROUTING_PROFILES } from "../search/profiles.js";
import type { SearchLocale } from "../search-utils.js";

const guardedFetchMock = vi.fn();

vi.mock("../security/guarded-fetch.js", () => ({
  guardedHttpFetch: (...args: unknown[]) => guardedFetchMock(...args),
}));

const locale: SearchLocale = {
  market: "en-US",
  acceptLanguage: "en-US,en;q=0.9",
};

describe("Webz.io News Search provider (#210)", () => {
  beforeEach(() => {
    guardedFetchMock.mockReset();
  });

  it("requires WEBZ_API_TOKEN for configurability and execution", async () => {
    vi.stubEnv("WEBZ_API_TOKEN", "");
    expect(isProviderConfigurable("webz")).toBe(false);
    await expect(searchWebz("global renewable energy", locale)).rejects.toThrow("WEBZ_API_TOKEN");

    vi.stubEnv("WEBZ_API_TOKEN", "test-webz-token");
    expect(isProviderConfigurable("webz")).toBe(true);
    const providers = buildProviders(["webz"]);
    expect(providers.map((p) => p.name)).toEqual(["webz"]);
  });

  it("posts to api.webz.io/api/news/context with Bearer auth, extracts site filter, and parses nested article results", async () => {
    vi.stubEnv("WEBZ_API_TOKEN", "secret-token");
    guardedFetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          query: "climate summit",
          total_results: 2,
          results: [
            {
              score: 9.2,
              text: "<b>Leaders</b> agreed on grid targets.",
              article: {
                title: "Climate <em>Summit</em> Reaches Deal",
                url: "https://news.example.com/climate-deal",
                published: "2026-11-20T10:15:00.000Z",
              },
            },
            {
              title: "Flat Format News Item",
              url: "https://news.example.com/flat-item",
              text: "Secondary report summary.",
              published: "2026-11-19",
            },
            {
              text: "Missing title and url should be skipped",
              article: {},
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const results = await searchWebz("climate summit site:news.example.com", locale);

    expect(guardedFetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = guardedFetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.webz.io/api/news/context");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({
      Authorization: "Bearer secret-token",
      "Content-Type": "application/json",
      "Accept-Language": "en-US,en;q=0.9",
    });
    expect(JSON.parse(String(init.body))).toEqual({
      query: "climate summit",
      k: 10,
      site: ["news.example.com"],
    });

    expect(results).toEqual([
      {
        title: "Climate Summit Reaches Deal",
        url: "https://news.example.com/climate-deal",
        snippet: "Leaders agreed on grid targets.",
        source: "webz",
        publishedAt: "2026-11-20",
      },
      {
        title: "Flat Format News Item",
        url: "https://news.example.com/flat-item",
        snippet: "Secondary report summary.",
        source: "webz",
        publishedAt: "2026-11-19",
      },
    ]);
  });

  it("throws on non-OK HTTP responses and respects AbortSignal", async () => {
    vi.stubEnv("WEBZ_API_TOKEN", "secret-token");
    guardedFetchMock.mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }));
    await expect(searchWebz("breaking news", locale)).rejects.toThrow("webz api returned HTTP 401");

    const controller = new AbortController();
    controller.abort();
    await expect(searchWebz("breaking news", locale, controller.signal)).rejects.toThrow("cancelled");
  });

  it("includes webz in news routing profile preference", () => {
    expect(ROUTING_PROFILES.news.preference).toContain("webz");
  });
});
