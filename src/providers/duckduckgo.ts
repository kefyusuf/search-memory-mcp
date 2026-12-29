import { parseDuckDuckGoResults, type SearchLocale } from "../search-utils.js";
import type { SearchResultItem } from "../cache/types.js";
import { fallbackFetchMs } from "./base.js";
import { fetchSearchHtml } from "./shared.js";
import { assertSearchDocumentOutcome } from "./html-outcome.js";
import { measureProviderPhaseSync } from "../runtime/provider-timing.js";

export async function searchDDG(
  query: string,
  locale: SearchLocale,
  signal?: AbortSignal,
  hasReadyFallback = false,
  fallbackDeadline?: number,
): Promise<SearchResultItem[]> {
  const url = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`;
  const html = await fetchSearchHtml("duckduckgo", url, locale, {
    accept: "text/html",
    signal,
    ...(hasReadyFallback ? { timeoutMs: fallbackFetchMs(fallbackDeadline, "ddg") } : {}),
  });
  return measureProviderPhaseSync("parseMs", () =>
    parseDuckDuckGoResults(html, (doc, resultCount) => assertSearchDocumentOutcome("duckduckgo", doc, resultCount)),
  );
}
