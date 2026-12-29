import { parseBingResults, type SearchLocale } from "../search-utils.js";
import type { SearchResultItem } from "../cache/types.js";
import { fallbackFetchMs, type BingRecoveryHint } from "./base.js";
import { fetchSearchHtml } from "./shared.js";
import { combineTimeoutSignal } from "../runtime/request-context.js";
import { assertSearchDocumentOutcome } from "./html-outcome.js";
import {
  measureProviderPhase,
  measureProviderPhaseSync,
  recordProviderEmptyRetry,
} from "../runtime/provider-timing.js";

const TOTAL_BUDGET_MS = 15_000;
const EMPTY_RETRY_DELAY_MS = 250;

function retryDelay(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, EMPTY_RETRY_DELAY_MS);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function searchBing(
  query: string,
  locale: SearchLocale,
  signal?: AbortSignal,
  hasReadyFallback = false,
  fallbackDeadline?: number,
  recovery?: BingRecoveryHint,
): Promise<SearchResultItem[]> {
  // The HTML endpoint returned false-empty pages with mkt; keep language in the existing request header.
  const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}`;
  const startedAt = performance.now();
  const deadlineSignal = combineTimeoutSignal(TOTAL_BUDGET_MS, signal);
  for (let attempt = 0; attempt < 2; attempt++) {
    deadlineSignal.throwIfAborted();
    if (attempt) recordProviderEmptyRetry();
    let retryAfterPresent = false;
    const html = await fetchSearchHtml("bing", url, locale, {
      // The last source keeps the full allowance. A retry never resets the outer deadline.
      timeoutMs: hasReadyFallback
        ? fallbackFetchMs(fallbackDeadline, attempt ? "bingRetry" : "bingFirst", recovery)
        : TOTAL_BUDGET_MS,
      signal: deadlineSignal,
      onResponseMetadata: (metadata) => {
        retryAfterPresent = metadata.retryAfterPresent;
      },
    });
    deadlineSignal.throwIfAborted();
    const results = measureProviderPhaseSync("parseMs", () =>
      parseBingResults(html, (doc, resultCount) => assertSearchDocumentOutcome("bing", doc, resultCount)),
    );
    const remaining = TOTAL_BUDGET_MS - (performance.now() - startedAt);
    if (remaining <= 0) throw new Error("bing exceeded 15000 ms budget");
    if (results.length || attempt || retryAfterPresent || remaining <= EMPTY_RETRY_DELAY_MS) return results;
    // Only a structurally validated clean empty reaches this point. No request
    // variant, identity switch or fresh timeout is introduced for the retry.
    await measureProviderPhase("waitMs", () => retryDelay(deadlineSignal));
  }
  return [];
}
