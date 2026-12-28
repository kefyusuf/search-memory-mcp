import { beforeEach, expect, it, vi } from "vitest";
import { searchBing } from "../providers/bing.js";
import { searchDDG } from "../providers/duckduckgo.js";
import { parseBingResults, parseDuckDuckGoResults } from "../search-utils.js";

const { constructed, closed, guardedFetchMock } = vi.hoisted(() => ({
  constructed: vi.fn(),
  closed: vi.fn(),
  guardedFetchMock: vi.fn(),
}));
vi.mock("../security/guarded-fetch.js", () => ({ guardedHttpFetch: guardedFetchMock }));
vi.mock("jsdom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("jsdom")>();
  return {
    ...actual,
    JSDOM: class extends actual.JSDOM {
      constructor(...args: ConstructorParameters<typeof actual.JSDOM>) {
        super(...args);
        constructed();
        const close = this.window.close.bind(this.window);
        this.window.close = () => {
          closed();
          close();
        };
      }
    },
  };
});

beforeEach(() => {
  constructed.mockClear();
  closed.mockClear();
  guardedFetchMock.mockReset();
});
const locale = { market: "en-US", acceptLanguage: "en-US" };
const bingResult =
  '<li class="b_algo"><h2><a href="https://example.org/documentation">Synthetic title</a></h2><div class="b_caption"><p>Synthetic snippet</p></div></li>';
const ddgResult =
  '<table><tr><td><a class="result-link" href="https://example.org/documentation">Synthetic title</a></td></tr><tr><td class="result-snippet">Synthetic snippet</td></tr></table>';

it.each([
  { name: "bing result", search: searchBing, html: bingResult, source: "bing" },
  { name: "ddg result", search: searchDDG, html: ddgResult, source: "duckduckgo" },
  {
    name: "bing empty",
    search: searchBing,
    html: '<ol id="b_results"><li class="b_no">No results</li></ol>',
    requests: 2,
  },
  { name: "ddg empty", search: searchDDG, html: '<div class="no-results">No results found</div>' },
  {
    name: "bing challenge",
    search: searchBing,
    html: '<form action="/turing/captcha">Synthetic verification</form>',
    error: "challenge page",
  },
  {
    name: "ddg challenge",
    search: searchDDG,
    html: '<form id="challenge-form" action="/anomaly.js">Synthetic verification</form>',
    error: "challenge page",
  },
  { name: "bing unknown", search: searchBing, html: "<main>Unknown layout</main>", error: "unrecognized response" },
  { name: "ddg unknown", search: searchDDG, html: "<main>Unknown layout</main>", error: "unrecognized response" },
])("constructs and closes one DOM per HTTP page for $name", async ({ search, html, source, error, requests = 1 }) => {
  guardedFetchMock.mockImplementation(async () => new Response(html));
  if (error) await expect(search("synthetic", locale)).rejects.toThrow(error);
  else
    expect(await search("synthetic", locale)).toEqual(
      source
        ? [{ title: "Synthetic title", url: "https://example.org/documentation", snippet: "Synthetic snippet", source }]
        : [],
    );
  expect(guardedFetchMock).toHaveBeenCalledTimes(requests);
  expect(constructed).toHaveBeenCalledTimes(requests);
  expect(closed).toHaveBeenCalledTimes(requests);
});

it.each([parseBingResults, parseDuckDuckGoResults])(
  "closes the shared document when an optional validator fails",
  (parse) => {
    expect(() =>
      parse(bingResult, () => {
        throw new Error("synthetic validation failure");
      }),
    ).toThrow("synthetic validation failure");
    expect(constructed).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
  },
);
