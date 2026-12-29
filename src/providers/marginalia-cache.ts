import { createHash } from "node:crypto";
import type { SearchLocale } from "../search-utils.js";
import { throwIfAborted } from "../runtime/request-context.js";
import { ProviderWaitDeferred, type SearchProvider } from "./base.js";
import type { SearchResultItem } from "../cache/types.js";
import { searchMarginalia } from "./marginalia.js";

const EMPTY_TTL_MS = 120_000;
const MAX_EMPTY_ENTRIES = 128;

/** Local provider-instance state; shared hosted providers deliberately do not use this cache. */
export function createMarginaliaProvider({
  now = () => performance.now(),
  cacheEmptyResults = true,
}: {
  now?: () => number;
  cacheEmptyResults?: boolean;
} = {}): SearchProvider {
  const entries = new Map<string, number>();
  let generation = 0;
  const keyFor = (query: string, locale: SearchLocale) =>
    createHash("sha256")
      .update(JSON.stringify([query, locale.market, locale.acceptLanguage]))
      .digest("hex");
  const hasCachedEmpty = (query: string, locale: SearchLocale): boolean => {
    const key = keyFor(query, locale);
    const expiresAt = entries.get(key);
    if (expiresAt === undefined) return false;
    if (expiresAt <= now()) {
      entries.delete(key);
      return false;
    }
    return true;
  };
  const execute =
    (deferWait: boolean): SearchProvider["execute"] =>
    async (query, locale, signal, _hasReadyFallback, fallbackDeadline) => {
      throwIfAborted(signal);
      if (cacheEmptyResults && hasCachedEmpty(query, locale)) return [];
      const startedGeneration = generation;
      const remember = (results: SearchResultItem[]) => {
        throwIfAborted(signal);
        if (cacheEmptyResults && startedGeneration === generation) {
          const key = keyFor(query, locale);
          entries.delete(key);
          if (results.length === 0) {
            entries.set(key, now() + EMPTY_TTL_MS);
            if (entries.size > MAX_EMPTY_ENTRIES) {
              const oldest = entries.keys().next().value;
              if (oldest !== undefined) entries.delete(oldest);
            }
          }
        }
        return results;
      };
      try {
        return remember(
          await searchMarginalia(
            query,
            locale,
            deferWait ? { deferWait, fallbackDeadline, ...(signal ? { signal } : {}) } : signal,
          ),
        );
      } catch (error) {
        if (!(error instanceof ProviderWaitDeferred)) throw error;
        throw new ProviderWaitDeferred(error.requestedWaitMs, async (resumeSignal) => {
          const results = await error.resume(resumeSignal);
          throwIfAborted(resumeSignal);
          return remember(results);
        });
      }
    };
  return {
    name: "marginalia",
    ...(cacheEmptyResults
      ? {
          hasCachedEmpty,
          clearCachedEmpty: () => {
            generation++;
            entries.clear();
          },
        }
      : {}),
    execute: execute(false),
    executeWithDeferredWait: execute(true),
  };
}
