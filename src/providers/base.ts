import type { SearchResultItem } from "../cache/types.js";
import type { SearchLocale } from "../search-utils.js";

export interface SearchProvider {
  name: string;
  execute(query: string, locale: SearchLocale, signal?: AbortSignal): Promise<SearchResultItem[]>;
}

/** A structurally confirmed verification page, not a valid empty result or ordinary failure. */
export class ProviderChallengeError extends Error {
  constructor(provider: string) {
    super(`${provider} returned a challenge page`);
    this.name = "ProviderChallengeError";
  }
}
