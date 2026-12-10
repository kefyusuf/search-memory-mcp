import type { SearchResultItem } from "../cache/types.js";
import { normalizePublishedDate } from "../documents/dates.js";
import type { SearchLocale } from "../search-utils.js";
import { extractSiteFilter } from "./api-query.js";
import { combineTimeoutSignal, fetchProvider, readCapped, stripTags } from "./shared.js";

type WebzArticle = {
  title?: string;
  url?: string;
  published?: string;
  text?: string;
};

type WebzResultEntry = {
  title?: string;
  url?: string;
  text?: string;
  published?: string;
  article?: WebzArticle;
};

type WebzApiResponse = {
  results?: WebzResultEntry[];
};

const WEBZ_NEWS_CONTEXT_URL = "https://api.webz.io/api/news/context";

/**
 * Webz.io News Search API (https://api.webz.io/api/news/context), used when
 * WEBZ_API_TOKEN is set. Searches global news from the last 30 days using
 * natural-language queries and returns ranked news articles with publish dates.
 */
async function searchWebzApi(
  query: string,
  locale: SearchLocale,
  apiToken: string,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  const { query: cleanQuery, includeDomain } = extractSiteFilter(query);
  const body: Record<string, unknown> = {
    query: cleanQuery,
    k: 10,
  };
  if (includeDomain) body.site = [includeDomain];

  const response = await fetchProvider(WEBZ_NEWS_CONTEXT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiToken}`,
      "Content-Type": "application/json",
      "Accept-Language": locale.acceptLanguage,
    },
    body: JSON.stringify(body),
    signal: combineTimeoutSignal(10_000, signal),
  });

  if (!response.ok) {
    // 401/403: invalid token; 429: rate limit or monthly quota exhausted.
    throw new Error(`webz api returned HTTP ${response.status}`);
  }

  const payload = JSON.parse(await readCapped(response)) as WebzApiResponse;
  const items: SearchResultItem[] = [];
  for (const entry of payload.results ?? []) {
    const resultUrl = (entry.article?.url ?? entry.url ?? "").trim();
    const title = stripTags(entry.article?.title ?? entry.title ?? "");
    if (!resultUrl || !title) continue;
    const snippet = stripTags(entry.text ?? entry.article?.text ?? "");
    const publishedAt = normalizePublishedDate(entry.article?.published ?? entry.published);
    items.push({
      title,
      url: resultUrl,
      snippet,
      source: "webz",
      ...(publishedAt ? { publishedAt } : {}),
    });
  }
  return items;
}

export async function searchWebz(
  query: string,
  locale: SearchLocale,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  const apiToken = (process.env.WEBZ_API_TOKEN ?? "").trim();
  if (!apiToken) throw new Error("webz api token missing: set WEBZ_API_TOKEN");
  return searchWebzApi(query, locale, apiToken, signal);
}
