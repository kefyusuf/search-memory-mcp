import { parseGoogleResults, type SearchLocale } from "../search-utils.js";
import type { SearchResultItem } from "../cache/types.js";
import { BROWSER_USER_AGENT, combineTimeoutSignal, fetchProvider, readCapped } from "./shared.js";

export async function searchGoogle(
  query: string,
  locale: SearchLocale,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  const url = `https://www.google.com/search?q=${encodeURIComponent(query)}&udm=14`;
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
    throw new Error(`google returned HTTP ${response.status}`);
  }

  const html = await readCapped(response);
  // Google now answers non-JavaScript clients with a redirect to an "enable JS"
  // page (HTTP 200). That is a block, not an empty result.
  if (html.includes("/httpservice/retry/enablejs")) {
    throw new Error("google returned a JavaScript-required page");
  }
  const results = parseGoogleResults(html);
  if (results.length === 0) {
    console.error("Warning: Google returned 0 parsed results; possible CAPTCHA or DOM change.");
  }

  return results;
}
