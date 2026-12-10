import { parseGoogleResults, type SearchLocale } from "../search-utils.js";
import type { SearchResultItem } from "../cache/types.js";
import { fetchSearchHtml } from "./shared.js";

export async function searchGoogle(
  query: string,
  locale: SearchLocale,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  const url = `https://www.google.com/search?q=${encodeURIComponent(query)}&udm=14`;
  const html = await fetchSearchHtml("google", url, locale, { signal });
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
