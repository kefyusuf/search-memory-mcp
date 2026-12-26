import { beforeEach, expect, it, vi } from "vitest";
import { searchBing } from "../providers/bing.js";

const { guardedFetchMock } = vi.hoisted(() => ({ guardedFetchMock: vi.fn() }));
vi.mock("../security/guarded-fetch.js", () => ({ guardedHttpFetch: guardedFetchMock }));
beforeEach(() => {
  guardedFetchMock.mockReset();
});

it.each([
  { query: "node.js release documentation", locale: { market: "en-US", acceptLanguage: "en-US,en;q=0.9" } },
  { query: "SQLite WAL yedekleme belgeleri", locale: { market: "tr-TR", acceptLanguage: "tr-TR,tr;q=0.9,en;q=0.7" } },
])(
  "keeps the exact public query and language header without the false-empty market parameter: $locale.market",
  async ({ query, locale }) => {
    guardedFetchMock.mockImplementation(
      async (url: string) =>
        new Response(
          new URL(url).searchParams.has("mkt")
            ? '<ol id="b_results"><li class="b_no">There are no results.</li></ol>'
            : '<ol id="b_results"><li class="b_algo"><h2><a href="https://example.org/documentation">Synthetic documentation</a></h2><div class="b_caption"><p>Public documentation</p></div></li></ol>',
        ),
    );
    const results = await searchBing(query, locale);
    expect(results).toEqual([
      {
        title: "Synthetic documentation",
        url: "https://example.org/documentation",
        snippet: "Public documentation",
        source: "bing",
      },
    ]);
    const [url, init] = guardedFetchMock.mock.calls[0]!;
    const target = new URL(url);
    expect(target.origin).toBe("https://www.bing.com");
    expect(target.pathname).toBe("/search");
    expect([...target.searchParams.entries()]).toEqual([["q", query]]);
    expect(init.headers["Accept-Language"]).toBe(locale.acceptLanguage);
  },
);

it("preserves cancellation without attempting another endpoint", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    searchBing("synthetic", { market: "en-US", acceptLanguage: "en-US" }, controller.signal),
  ).rejects.toThrow();
  expect(guardedFetchMock).not.toHaveBeenCalled();
});
