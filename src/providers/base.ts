import type { SearchResultItem } from "../cache/types.js";
import type { SearchLocale } from "../search-utils.js";

// Soft monotonic target, not a cancellation deadline for the last available source.
export const FALLBACK_TARGET_MS = 5000;
export const DDG_FETCH_MS = 1500;
export const PEER_VALIDATION_MS = 1_000;
const MIN_MARGINALIA_TRIAL_MS = 900;
const RECOVERY_RESERVE_MS = 1800;
const COMPLETION_MARGIN_MS = 100;
const MIN_FETCH_MS = 500;

// Reserve a wait page plus continuation after a recent hit. If DDG validation
// stalled without that evidence, keep only a short direct-recovery reserve.
const BING_FIRST_BUDGETS = {
  normal: { minimumMs: 2000, reserveMs: RECOVERY_RESERVE_MS },
  "recent-success": { minimumMs: 1800, reserveMs: 2100 },
  "dns-pressure": { minimumMs: 2000, reserveMs: MIN_FETCH_MS },
};
export type BingRecoveryHint = keyof typeof BING_FIRST_BUDGETS;

// Both initial admission and a short upstream wait must leave room for the ordinary Bing floor.
export const BING_FALLBACK_RESERVE_MS = BING_FIRST_BUDGETS.normal.minimumMs + COMPLETION_MARGIN_MS;
export const MARGINALIA_TRIAL_MIN_REMAINING_MS = MIN_MARGINALIA_TRIAL_MS + BING_FALLBACK_RESERVE_MS;

// Only start a backup check if the initial connection is still pending at the ordinary Bing floor.
export const BACKUP_DNS_DELAY_MS = BING_FIRST_BUDGETS.normal.minimumMs;

export function fallbackFetchMs(
  deadline: number | undefined,
  stage: "ddg" | "marginaliaTrial" | "bingFirst" | "bingRetry",
  recovery: BingRecoveryHint = "normal",
): number {
  const remaining = deadline === undefined ? 0 : deadline - performance.now();
  if (stage === "marginaliaTrial") {
    // Spend the unused recovery reserve before Bing, with a short floor for admitted trials.
    const spent = Math.max(0, FALLBACK_TARGET_MS - remaining);
    return Math.max(MIN_MARGINALIA_TRIAL_MS, Math.floor(RECOVERY_RESERVE_MS - spent));
  }
  if (stage === "bingFirst") {
    const { minimumMs, reserveMs } = BING_FIRST_BUDGETS[recovery];
    // Once even the minimum would consume the target, shortening the
    // original floor can only lose a late result.
    if (remaining <= minimumMs) return BING_FIRST_BUDGETS.normal.minimumMs;
    const available = Math.min(remaining, FALLBACK_TARGET_MS) - reserveMs - COMPLETION_MARGIN_MS;
    return Math.max(minimumMs, Math.floor(available));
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
    bingRecovery?: BingRecoveryHint,
  ): Promise<SearchResultItem[]>;
  /** Optional request-local wait handoff; ordinary execution remains unchanged. */
  executeWithDeferredWait?: SearchProvider["execute"];
  /** Fixed public origin eligible for a query-free backup check during a stalled request. */
  readonly precheckOrigin?: string;
  /** Exact local negative-cache lookup; never implies a live provider call. */
  hasCachedEmpty?(query: string, locale: SearchLocale): boolean;
  /** Only affects optional priority. The provider remains available for fallback. */
  shouldYieldTrial?(locale: SearchLocale): boolean;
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

/** The local priority window ended before the regular provider budget. */
export class ProviderTrialTimeoutError extends Error {
  override name = "ProviderTrialTimeoutError";
}

/** A structurally confirmed verification page, not a valid empty result or ordinary failure. */
export class ProviderChallengeError extends Error {
  constructor(provider: string) {
    super(`${provider} returned a challenge page`);
    this.name = "ProviderChallengeError";
  }
}
