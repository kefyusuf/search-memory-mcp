import type { SearchLocale } from "../search-utils.js";
import type { SearchResultItem } from "../cache/types.js";
import type { SearchProvider } from "./base.js";
import { searchBing } from "./bing.js";
import { searchBrave } from "./brave.js";
import { searchDDG } from "./duckduckgo.js";
import { searchExa } from "./exa.js";
import { searchGoogle } from "./google.js";
import { searchMarginalia } from "./marginalia.js";
import { createMarginaliaProvider } from "./marginalia-cache.js";
import { searchSearXng } from "./searxng.js";
import { searchTavily } from "./tavily.js";
import { searchWebz } from "./webz.js";
import { searchYahoo } from "./yahoo.js";

type ProviderExecutor = (query: string, locale: SearchLocale, signal?: AbortSignal) => Promise<SearchResultItem[]>;

const REQUIRED_PROVIDER_ENV: Record<string, string> = {
  tavily: "TAVILY_API_KEY",
  exa: "EXA_API_KEY",
  webz: "WEBZ_API_TOKEN",
  searxng: "SEARXNG_BASE_URL",
};

/** Providers that require an API key or base URL cannot run without it; dropping them keeps executor attempts honest. */
export function isProviderConfigurable(name: string): boolean {
  const envKey = REQUIRED_PROVIDER_ENV[name];
  if (!envKey || process.env[envKey]?.trim()) return true;
  console.error(`Search provider skipped: ${name} requires ${envKey}`);
  return false;
}

export function buildProviders(
  order: string[],
  { cacheEmptyResults = true }: { cacheEmptyResults?: boolean } = {},
): SearchProvider[] {
  const registry: Partial<Record<string, ProviderExecutor>> = {
    duckduckgo: searchDDG,
    bing: searchBing,
    brave: searchBrave,
    google: searchGoogle,
    searxng: searchSearXng,
    yahoo: searchYahoo,
    marginalia: searchMarginalia,
    tavily: searchTavily,
    exa: searchExa,
    webz: searchWebz,
  };

  const providers: SearchProvider[] = [];

  for (const name of order) {
    const execute = registry[name];
    if (execute) {
      providers.push(name === "marginalia" && cacheEmptyResults ? createMarginaliaProvider() : { name, execute });
      console.error(`Search provider registered: ${name}`);
    } else {
      console.error(`Unknown search provider in SEARCH_PROVIDERS: ${name}`);
    }
  }

  if (providers.length === 0) {
    console.error("No valid search providers configured. Defaulting to duckduckgo.");
    return [{ name: "duckduckgo", execute: searchDDG }];
  }

  return providers;
}
