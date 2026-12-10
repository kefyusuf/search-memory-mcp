import { parseYahooResults, type SearchLocale } from "../search-utils.js";
import type { SearchResultItem } from "../cache/types.js";
import { fetchSearchHtml } from "./shared.js";

export async function searchYahoo(
  query: string,
  locale: SearchLocale,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  const url = `https://search.yahoo.com/search?p=${encodeURIComponent(query)}`;
  return parseYahooResults(await fetchSearchHtml("yahoo", url, locale, { signal }));
}
