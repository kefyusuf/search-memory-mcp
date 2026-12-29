import type { SearchResultItem } from "../cache/types.js";
import type { SearchLocale } from "../search-utils.js";

// Soft monotonic target, not a cancellation deadline for the last available source.
export const FALLBACK_TARGET_MS = 5000;
export const DDG_FETCH_MS = 1500;
const RECOVERY_RESERVE_MS = 1800;
const COMPLETION_MARGIN_MS = 100;
const MIN_FETCH_MS = 500;

export function fallbackFetchMs(deadline: number | undefined, stage: "ddg" | "bingFirst" | "bingRetry"): number {
  const remaining = deadline === undefined ? 0 : deadline - performance.now();
  if (stage === "bingFirst") {
    // Keep room for a useful first response even after a slow DDG attempt.
    // The same signal covers validation, redirects, headers and the entire body.
    const available = Math.min(remaining, FALLBACK_TARGET_MS) - RECOVERY_RESERVE_MS - COMPLETION_MARGIN_MS;
    return Math.max(2000, Math.floor(available));
  }
  // Once the target is missed, shortening the legacy allowance cannot recover it.
  if (remaining <= 0) return stage === "ddg" ? DDG_FETCH_MS : 1000;
  const maximum = stage === "ddg" ? DDG_FETCH_MS : 2000;
  const available = remaining - RECOVERY_RESERVE_MS - COMPLETION_MARGIN_MS;
  return Math.max(MIN_FETCH_MS, Math.min(maximum, Math.floor(available)));
}

export interface SearchProvider {
  name: string;
  execute(
    query: string,
    locale: SearchLocale,
    signal?: AbortSignal,
    hasReadyFallback?: boolean,
    fallbackDeadline?: number,
  ): Promise<SearchResultItem[]>;
  /** Optional request-local wait handoff; ordinary execution remains unchanged. */
  executeWithDeferredWait?(query: string, locale: SearchLocale, signal?: AbortSignal): Promise<SearchResultItem[]>;
  /** Exact local negative-cache lookup; never implies a live provider call. */
  hasCachedEmpty?(query: string, locale: SearchLocale): boolean;
  clearCachedEmpty?(): void;
}

/** A consumed wait page with no active socket/timer; its continuation is one-shot. */
export class ProviderWaitDeferred extends Error {
  readonly resume: (signal?: AbortSignal) => Promise<SearchResultItem[]>;

  constructor(
    readonly requestedWaitMs: number,
    continuation: (signal?: AbortSignal) => Promise<SearchResultItem[]>,
  ) {
    super("provider deferred a requested wait");
    this.name = "ProviderWaitDeferred";
    let used = false;
    this.resume = (signal) => {
      if (used) return Promise.reject(new Error("provider continuation already resumed"));
      used = true;
      return continuation(signal);
    };
  }
}

/** A structurally confirmed verification page, not a valid empty result or ordinary failure. */
export class ProviderChallengeError extends Error {
  constructor(provider: string) {
    super(`${provider} returned a challenge page`);
    this.name = "ProviderChallengeError";
  }
}
