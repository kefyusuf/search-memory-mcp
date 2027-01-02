import { createHash } from "node:crypto";
import type { SearchLocale } from "../search-utils.js";
import { throwIfAborted } from "../runtime/request-context.js";
import { ProviderWaitDeferred, type SearchProvider } from "./base.js";
import type { SearchResultItem } from "../cache/types.js";
import { MARGINALIA_ORIGIN, searchMarginalia } from "./marginalia.js";

const EMPTY_TTL_MS = 120_000;
const MAX_EMPTY_ENTRIES = 128;
const TRIAL_MISS_WINDOW_MS = 30_000;

const trialLocale = ({ market, acceptLanguage }: SearchLocale) => JSON.stringify([market, acceptLanguage]);

/** Local provider-instance state; shared hosted providers deliberately do not use this cache. */
export function createMarginaliaProvider({
  now = () => performance.now(),
  cacheEmptyResults = true,
}: {
  now?: () => number;
  cacheEmptyResults?: boolean;
} = {}): SearchProvider {
  const entries = new Map<string, { at: number; trialLocale?: string }>();
  let generation = 0;
  const keyFor = (query: string, locale: SearchLocale) =>
    createHash("sha256")
      .update(JSON.stringify([query, locale.market, locale.acceptLanguage]))
      .digest("hex");
  const hasCachedEmpty = (query: string, locale: SearchLocale): boolean => {
    const key = keyFor(query, locale);
    const entry = entries.get(key);
    if (!entry) return false;
    if (now() - entry.at >= EMPTY_TTL_MS) {
      entries.delete(key);
      return false;
    }
    return true;
  };
  const shouldYieldTrial = (locale: SearchLocale): boolean => {
    const scope = trialLocale(locale);
    const since = now() - TRIAL_MISS_WINDOW_MS;
    // Count distinct live misses in the bounded local cache. Reads never extend the window.
    let misses = 0;
    for (const entry of entries.values()) {
      if (entry.at > since && entry.trialLocale === scope && ++misses === 2) return true;
    }
    return false;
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
            entries.set(key, {
              at: now(),
              ...(fallbackDeadline !== undefined ? { trialLocale: trialLocale(locale) } : {}),
            });
            if (entries.size > MAX_EMPTY_ENTRIES) {
              const oldest = entries.keys().next().value;
              if (oldest !== undefined) entries.delete(oldest);
            }
          } else if (entries.size) {
            // Recovery restores the opportunity without invalidating exact negatives.
            const scope = trialLocale(locale);
            for (const entry of entries.values()) {
              if (entry.trialLocale === scope) delete entry.trialLocale;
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
    precheckOrigin: MARGINALIA_ORIGIN,
    ...(cacheEmptyResults
      ? {
          hasCachedEmpty,
          shouldYieldTrial,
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
