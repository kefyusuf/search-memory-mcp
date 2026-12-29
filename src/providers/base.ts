import type { SearchResultItem } from "../cache/types.js";
import type { SearchLocale } from "../search-utils.js";

export interface SearchProvider {
  name: string;
  execute(
    query: string,
    locale: SearchLocale,
    signal?: AbortSignal,
    hasReadyFallback?: boolean,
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
