import type { SearchResultItem } from "../cache/types.js";
import type { SearchLocale } from "../search-utils.js";
import { combineTimeoutSignal, fetchProvider, readCapped } from "./shared.js";
import { SERVER_VERSION } from "../version.js";

type SearXngJsonResult = {
  title?: string;
  url?: string;
  content?: string;
  engine?: string;
  engines?: string[];
};

type SearXngJsonResponse = {
  results?: SearXngJsonResult[];
};

function resolveBaseUrl(): string | null {
  const raw = (process.env.SEARXNG_BASE_URL || "").trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, "");
}

function parseSearXngResults(payload: SearXngJsonResponse): SearchResultItem[] {
  const results = payload.results ?? [];
  const items: SearchResultItem[] = [];

  for (const result of results) {
    const url = (result.url || "").trim();
    const title = (result.title || "").trim();
    if (!url || !title) continue;

    items.push({
      title,
      url,
      snippet: (result.content || "").trim(),
      source: "searxng",
    });
  }

  return items;
}

/**
 * SearXNG meta-search via its JSON API. Requires SEARXNG_BASE_URL and a
 * SearXNG instance with the JSON format enabled (self-hosted or a trusted
 * public instance). No API key is needed.
 */
export async function searchSearXng(
  query: string,
  locale: SearchLocale,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  const baseUrl = resolveBaseUrl();
  if (!baseUrl) {
    console.error("SearXNG provider skipped: SEARXNG_BASE_URL is not set");
    return [];
  }

  const url = new URL(`${baseUrl}/search`);
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");
  url.searchParams.set("language", locale.market.split("-")[0] || "en");

  // Self-hosted SearXNG instances may live on private networks; the operator
  // opts out of the outbound guard explicitly. Public instances stay guarded.
  const allowPrivate = ["true", "1"].includes((process.env.SEARXNG_UNGUARDED ?? "").trim().toLowerCase());
  const response = await fetchProvider(
    url.toString(),
    {
      headers: {
        "User-Agent": `search-memory-mcp/${SERVER_VERSION}`,
        Accept: "application/json",
        "Accept-Language": locale.acceptLanguage,
      },
      signal: combineTimeoutSignal(10_000, signal),
    },
    { allowPrivate },
  );

  if (!response.ok) {
    throw new Error(`searxng returned HTTP ${response.status}`);
  }

  const text = await readCapped(response);
  let payload: SearXngJsonResponse;
  try {
    payload = JSON.parse(text) as SearXngJsonResponse;
  } catch {
    // A block page or outage must surface as an error, not as "no results"
    // (same contract as the other providers; empty results feed the health
    // tracker wrong signals).
    throw new Error("searxng returned a non-JSON response (possible block page)");
  }

  return parseSearXngResults(payload);
}
