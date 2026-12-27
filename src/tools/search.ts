import { extractAnswerFromDocuments, formatSearchResults } from "../answer-extraction.js";
import type { CrossLingualEngine } from "../cache/crosslingual.js";
import { searchCacheTtlMs } from "../cache/search-ttl.js";
import type { SemanticCache } from "../cache/semantic-cache.js";
import type { SearchResultItem } from "../cache/types.js";
import { buildAnswerJson, buildSearchJson, formatToolResult, type OutputFormat } from "../format/structured-output.js";
import { logEvent } from "../observability/logger.js";
import { formatTraceSummary, SearchTrace } from "../observability/search-trace.js";
import type { SearchProvider } from "../providers/base.js";
import type { ProviderHealthTracker } from "../providers/health.js";
import type { TokenBucket } from "../rate-limiter.js";
import { throwIfAborted } from "../runtime/request-context.js";
import { SingleFlight } from "../runtime/single-flight.js";
import { filterResultsByDate } from "../search/date-filter.js";
import { executeProviderSearch, executeSearchPlan, type ProviderAttempt } from "../search/executor.js";
import { detectHeuristicIntent } from "../search/heuristics.js";
import type { IntentDetector } from "../search/intent.js";
import { fuseQueryResults } from "../search/multi-query.js";
import { planSearch } from "../search/planner.js";
import { expandQuery } from "../search/query-rewrite.js";
import { rerankResults, type CrossEncoderReranker } from "../search/rerank.js";
import { filterSearchResultsByDomain, normalizeDomainFilter, resolveSearchLocale } from "../search-utils.js";
import { wrapUntrusted } from "../security/untrusted.js";
import { SearchSchema } from "./schemas.js";
import { errorResult, rateLimitError, textResult, type ToolResult } from "./types.js";

export { SearchSchema };

export type SearchTraceEntry = {
  query: string;
  totalMs: number;
  cache?: string;
  strategy?: string;
  resultCount?: number;
};

/** Bounded in-process history of recent searches, reported by server_status. */
export class SearchTraceHistory {
  private readonly entries: SearchTraceEntry[] = [];

  constructor(private readonly limit = 20) {}

  push(entry: SearchTraceEntry): void {
    if (this.limit <= 0) return;
    this.entries.push(entry);
    if (this.entries.length > this.limit) this.entries.shift();
  }

  /** Newest first. */
  recent(count = this.limit): SearchTraceEntry[] {
    return [...this.entries].reverse().slice(0, count);
  }
}

export type FetchedPage = { url: string; title: string; content: string };

function describeAttempt(attempt: ProviderAttempt): string {
  switch (attempt.status) {
    case "error":
      return `${attempt.provider} failed (${attempt.error || "unknown error"})`;
    case "empty":
      return attempt.cachedEmpty
        ? `${attempt.provider} reused a recent empty result`
        : `${attempt.provider} returned no results`;
    case "backoff":
      return `${attempt.provider} skipped (temporarily disabled after repeated failures)`;
    default:
      return `${attempt.provider} returned ${attempt.resultCount} results`;
  }
}

/** A short note for text output when some providers did not contribute. */
function providerNotes(attempts: ProviderAttempt[]): string {
  const problems = attempts.filter((attempt) => attempt.status !== "ok");
  return problems.length > 0 ? `\n\nProvider notes: ${problems.map(describeAttempt).join("; ")}.` : "";
}

/** Getters are read per call so tests and runtime reconfiguration can swap them. */
export type SearchToolDeps = {
  searchLimiter: TokenBucket;
  cache: () => SemanticCache;
  providers: () => SearchProvider[];
  healthTracker: () => ProviderHealthTracker;
  intentDetector: IntentDetector;
  crossLingual: CrossLingualEngine | null;
  reranker: CrossEncoderReranker | null;
  fetchPage: (url: string, signal?: AbortSignal) => Promise<FetchedPage | null>;
  traces: SearchTraceHistory;
};

function formatSearchHitResponse(
  query: string,
  limitedResults: SearchResultItem[],
  strategy: string,
  outputFormat: OutputFormat,
): ToolResult {
  const payload = buildSearchJson(query, limitedResults, { strategy, cache: "hit" });
  // Give looping clients a visible repeat signal: an identical query
  // always returns these same cached results, so searching again cannot
  // add information.
  const cacheHitNote =
    outputFormat === "json"
      ? ""
      : "\n\nNote: this exact query was answered before — these are the same cached results. Answer from them, or change the query meaningfully instead of repeating it.";
  return textResult(
    outputFormat === "json"
      ? formatToolResult(payload, "json")
      : wrapUntrusted(formatSearchResults(query, limitedResults)) + cacheHitNote,
    payload,
  );
}

function formatSearchMissResponse(
  query: string,
  limitedResults: SearchResultItem[],
  strategy: string,
  outputFormat: OutputFormat,
  attempts: ProviderAttempt[],
): ToolResult {
  const payload = {
    ...buildSearchJson(query, limitedResults, { strategy, cache: "miss", resultCount: limitedResults.length }),
    providerAttempts: attempts,
  };
  return textResult(
    outputFormat === "json"
      ? formatToolResult(payload, "json")
      : wrapUntrusted(formatSearchResults(query, limitedResults)) + providerNotes(attempts),
    payload,
  );
}

async function runQueriesAcrossProviders(params: {
  queries: string[];
  normalizedDomain: string | undefined;
  providers: SearchProvider[];
  queryLocale: ReturnType<typeof resolveSearchLocale>;
  searchPlan: ReturnType<typeof planSearch> | null;
  strategy: string;
  healthTracker: ProviderHealthTracker;
  domainResultFilter: ((candidates: SearchResultItem[]) => SearchResultItem[]) | undefined;
  onAttempt: (attempt: ProviderAttempt) => void;
  signal: AbortSignal | undefined;
}): Promise<SearchResultItem[]> {
  const {
    queries,
    normalizedDomain,
    providers,
    queryLocale,
    searchPlan,
    strategy,
    healthTracker,
    domainResultFilter,
    onAttempt,
    signal,
  } = params;
  const resultSets = await Promise.all(
    queries.map((variant) => {
      const providerQuery = normalizedDomain ? `${variant} site:${normalizedDomain}` : variant;
      return searchPlan
        ? executeSearchPlan({
            providers,
            query: providerQuery,
            locale: queryLocale,
            plan: searchPlan,
            healthTracker,
            resultFilter: domainResultFilter,
            onAttempt,
            signal,
          })
        : executeProviderSearch({
            providers,
            query: providerQuery,
            locale: queryLocale,
            strategy: strategy === "aggregate" ? "aggregate" : "fallback",
            healthTracker,
            resultFilter: domainResultFilter,
            onAttempt,
            signal,
          });
    }),
  );
  return resultSets.length > 1 ? fuseQueryResults(resultSets) : resultSets[0];
}

export function createSearchHandler(deps: SearchToolDeps) {
  const { searchLimiter, intentDetector, crossLingual, reranker, traces } = deps;
  const inflightSearches = new SingleFlight<SearchResultItem[]>();

  const finalizeTrace = (trace: SearchTrace, resultCount: number): void => {
    const snapshot = trace.toJSON();
    traces.push({
      query: snapshot.query,
      totalMs: snapshot.totalMs,
      cache: String(snapshot.meta.cache ?? ""),
      strategy: String(snapshot.meta.strategy ?? ""),
      resultCount,
    });
    if (process.env.TRACE_SEARCHES === "true" || process.env.TRACE_SEARCHES === "1") {
      console.error(formatTraceSummary(trace));
    }
  };

  const rankResults = (
    query: string,
    results: SearchResultItem[],
    limit: number,
    queryVector?: number[] | null,
    signal?: AbortSignal,
  ) =>
    reranker
      ? rerankResults(query, results, { scorer: reranker.asScorer(), limit })
      : deps.cache().reRankResults(query, results, limit, queryVector, signal);

  const buildDeepResponse = async (
    query: string,
    results: SearchResultItem[],
    maxResults: number,
    format: OutputFormat,
    queryVector?: number[] | null,
    signal?: AbortSignal,
  ): Promise<ToolResult> => {
    throwIfAborted(signal);
    const rankedResults = (await rankResults(query, results, maxResults, queryVector, signal)).slice(0, maxResults);
    throwIfAborted(signal);
    const urls = rankedResults
      .slice(0, 2)
      .map((result) => result.url)
      .filter(Boolean);
    const pages = await Promise.all(urls.map((url) => deps.fetchPage(url, signal)));
    throwIfAborted(signal);
    const validPages = pages.filter((page) => page !== null);

    if (validPages.length > 0) {
      const answer = extractAnswerFromDocuments(
        query,
        validPages.map((page) => ({ title: page.title, url: page.url, content: page.content })),
      );
      const payload = buildAnswerJson(
        query,
        answer,
        validPages.map((page) => ({ url: page.url, title: page.title })),
      );
      return textResult(format === "json" ? formatToolResult(payload, "json") : wrapUntrusted(answer), payload);
    }

    const payload = buildSearchJson(query, rankedResults, { deep: true, pagesFetched: 0 });
    return textResult(
      format === "json" ? formatToolResult(payload, "json") : wrapUntrusted(formatSearchResults(query, rankedResults)),
      payload,
    );
  };

  return async (args: unknown, signal?: AbortSignal): Promise<ToolResult> => {
    throwIfAborted(signal);
    const limited = rateLimitError(searchLimiter, "web_search", "RATE_LIMIT_SEARCH_PER_MIN", "10");
    if (limited) return limited;

    const {
      query,
      expand_query = false,
      deep = false,
      max_results = 5,
      domain,
      from_date,
      to_date,
      format = "text",
      strategy = "fallback",
    } = SearchSchema.parse(args);

    const outputFormat: OutputFormat = format;
    const cache = deps.cache();
    // Share one query embedding across cache get/set/re-rank for this request.
    // Keyed by text so a domain-filtered cache key and the raw query stay distinct.
    const vectorMemo = new Map<string, Promise<number[] | null>>();
    const embedOnce = (text: string): Promise<number[] | null> => {
      let pending = vectorMemo.get(text);
      if (!pending) {
        pending = cache.embedQuery(text, signal);
        vectorMemo.set(text, pending);
      }
      return pending;
    };
    const providers = deps.providers();
    const normalizedDomain = normalizeDomainFilter(domain);
    const cacheKey = normalizedDomain ? `${query} domain:${normalizedDomain}` : query;
    const detectedLanguage = crossLingual ? await crossLingual.detectLanguage(query).catch(() => null) : null;
    const queryLocale = resolveSearchLocale(query, detectedLanguage);

    // Resolve auto planning up front so cache lookups can be namespaced by the
    // actual plan instead of bypassing the cache for non-fallback strategies.
    let searchPlan: ReturnType<typeof planSearch> | null = null;
    if (strategy === "auto") {
      const detection = await intentDetector.detect(query);
      searchPlan = planSearch({
        intent: detection.intent,
        configuredProviderNames: providers.map((provider) => provider.name),
      });
      console.error(`Auto search intent: ${detection.intent} (${detection.source})`);
      console.error(
        `Auto search plan: ${searchPlan.strategy} [${searchPlan.primaryProviderNames.join(", ")}]` +
          (searchPlan.fallbackProviderNames.length > 0
            ? `, fallback [${searchPlan.fallbackProviderNames.join(", ")}]`
            : ""),
      );
    }

    const baseCacheNamespace = searchPlan
      ? `auto:${searchPlan.profileVersion}:${searchPlan.intent}:${searchPlan.primaryProviderNames.join(",")}`
      : strategy;
    const executionNamespace = expand_query ? `${baseCacheNamespace}:expand:v1` : baseCacheNamespace;
    // Filters are exact cache constraints, not semantic similarity signals.
    const cacheNamespace =
      normalizedDomain || from_date || to_date
        ? `${executionNamespace}:filters:v1:${JSON.stringify([normalizedDomain ?? "", from_date ?? "", to_date ?? ""])}`
        : executionNamespace;
    const dateRange =
      from_date || to_date
        ? {
            ...(from_date !== undefined ? { from: from_date } : {}),
            ...(to_date !== undefined ? { to: to_date } : {}),
          }
        : undefined;
    const applyFilters = (candidates: SearchResultItem[]) =>
      filterResultsByDate(filterSearchResultsByDomain(candidates, normalizedDomain), dateRange, { keepUndated: true });
    const queries = expand_query
      ? expandQuery(query, {
          maxVariants: 2,
          context: searchPlan ? { intent: searchPlan.intent } : {},
        })
      : [query];

    const trace = new SearchTrace(query);
    trace.setMeta({
      strategy,
      domain: normalizedDomain ?? "",
      max_results,
      deep,
      cache_namespace: cacheNamespace,
      expand_query,
      query_variants: queries.length,
    });
    if (searchPlan) {
      trace.setMeta({ intent: searchPlan.intent, plan: searchPlan.strategy });
    }

    trace.startStage("cache.lookup");
    const cacheKeyVector = await embedOnce(cacheKey);
    const cacheCandidates = await cache.get(cacheKey, cacheNamespace, cacheKeyVector, signal);
    const cached = cacheCandidates === null ? null : applyFilters(cacheCandidates);

    if (cached !== null && cached.length > 0) {
      trace.endStage("cache.lookup", { status: "ok", resultCount: cached.length });
      trace.setMeta({ cache: "hit" });
      finalizeTrace(trace, cached.length);
      logEvent("debug", "semantic_cache_hit", { cacheNamespace, resultCount: cached.length });
      if (deep) {
        return buildDeepResponse(query, cached, max_results, outputFormat, await embedOnce(query), signal);
      }
      const limitedResults = (await rankResults(query, cached, max_results, await embedOnce(query), signal)).slice(
        0,
        max_results,
      );
      return formatSearchHitResponse(query, limitedResults, strategy, outputFormat);
    }

    trace.endStage("cache.lookup", { status: "empty", error: "miss" });
    trace.setMeta({ cache: "miss" });

    const attempts: ProviderAttempt[] = [];
    const onAttempt = (attempt: ProviderAttempt) => {
      attempts.push(attempt);
    };
    const domainResultFilter = normalizedDomain
      ? (candidates: SearchResultItem[]) => filterSearchResultsByDomain(candidates, normalizedDomain)
      : undefined;
    trace.startStage("providers");
    const flightKey = `${cacheNamespace}\0${cacheKey}`;
    const rawResults = await inflightSearches.run(flightKey, () =>
      runQueriesAcrossProviders({
        queries,
        normalizedDomain,
        providers,
        queryLocale,
        searchPlan,
        strategy,
        healthTracker: deps.healthTracker(),
        domainResultFilter,
        onAttempt,
        signal,
      }),
    );
    throwIfAborted(signal);
    trace.endStage("providers", {
      status: rawResults.length > 0 ? "ok" : "empty",
      resultCount: rawResults.length,
    });

    trace.startStage("filters");
    const results = applyFilters(rawResults);

    if (results.length === 0) {
      trace.endStage("filters", { status: "empty", resultCount: 0 });
      finalizeTrace(trace, 0);
      const failure = errorResult(
        normalizedDomain
          ? `No results matched the domain filter "${normalizedDomain}". Try a broader search or fetch_content with a direct URL.`
          : `Web search is currently unavailable (all providers returned no results${attempts.length > 0 ? `: ${attempts.map(describeAttempt).join("; ")}` : ""}). Try using fetch_content with a direct URL instead, or retry the search later.`,
      );
      return {
        ...failure,
        structuredContent: { ...buildSearchJson(query, [], { strategy, cache: "miss" }), providerAttempts: attempts },
      };
    }

    trace.endStage("filters", { status: "ok", resultCount: results.length });
    throwIfAborted(signal);
    // Preserve provider candidates; reapply filters on every hit before output/fetch.
    const cacheIntent = searchPlan?.intent ?? detectHeuristicIntent(query) ?? "general";
    await cache.set(
      cacheKey,
      rawResults,
      cacheNamespace,
      { ttlMs: searchCacheTtlMs(cacheIntent), signal },
      cacheKeyVector,
    );

    if (!deep) {
      const ranked = await rankResults(query, results, max_results, await embedOnce(query), signal);
      finalizeTrace(trace, ranked.length);
      return formatSearchMissResponse(query, ranked.slice(0, max_results), strategy, outputFormat, attempts);
    }

    finalizeTrace(trace, results.length);
    return buildDeepResponse(query, results, max_results, outputFormat, await embedOnce(query), signal);
  };
}
