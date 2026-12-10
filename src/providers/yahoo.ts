import { parseYahooResults, type SearchLocale } from "../search-utils.js";
import type { SearchResultItem } from "../cache/types.js";
import { BROWSER_USER_AGENT, combineTimeoutSignal, fetchProvider, readCapped } from "./shared.js";

export async function searchYahoo(
  query: string,
  locale: SearchLocale,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  const url = `https://search.yahoo.com/search?p=${encodeURIComponent(query)}`;
  const response = await fetchProvider(url, {
    headers: {
      "User-Agent": BROWSER_USER_AGENT,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": locale.acceptLanguage,
    },
    signal: combineTimeoutSignal(10_000, signal),
  });

  if (!response.ok) {
    // A block (403/429) or outage must surface as an error, not as "no results".
    throw new Error(`yahoo returned HTTP ${response.status}`);
  }

  return parseYahooResults(await readCapped(response));
}
