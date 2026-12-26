import { parseDuckDuckGoResults, type SearchLocale } from "../search-utils.js";
import type { SearchResultItem } from "../cache/types.js";
import { fetchSearchHtml } from "./shared.js";
import { assertHtmlSearchOutcome } from "./html-outcome.js";

export async function searchDDG(
  query: string,
  locale: SearchLocale,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  const url = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`;
  const html = await fetchSearchHtml("duckduckgo", url, locale, { accept: "text/html", signal });
  const results = parseDuckDuckGoResults(html);
  assertHtmlSearchOutcome("duckduckgo", html, results.length);
  return results;
}
