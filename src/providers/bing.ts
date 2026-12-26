import { parseBingResults, type SearchLocale } from "../search-utils.js";
import type { SearchResultItem } from "../cache/types.js";
import { fetchSearchHtml } from "./shared.js";
import { assertHtmlSearchOutcome } from "./html-outcome.js";

export async function searchBing(
  query: string,
  locale: SearchLocale,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  // The HTML endpoint returned false-empty pages with mkt; keep language in the existing request header.
  const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}`;
  const html = await fetchSearchHtml("bing", url, locale, { timeoutMs: 15_000, signal });
  const results = parseBingResults(html);
  assertHtmlSearchOutcome("bing", html, results.length);
  return results;
}
