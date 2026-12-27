import { beforeEach, expect, it, vi } from "vitest";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { WEB_SEARCH_OUTPUT_SCHEMA } from "../tools/output-schemas.js";
import { createMarginaliaProvider } from "../providers/marginalia-cache.js";
import { searchMarginalia } from "../providers/marginalia.js";
import { buildProviders } from "../providers/registry.js";
import { ProviderHealthTracker } from "../providers/health.js";
import { executeProviderSearch, type ProviderAttempt } from "../search/executor.js";
import { runProviderBaseline, resolveBenchmarkLocale } from "../eval/provider-benchmark.js";
import { createClearCacheHandler } from "../tools/cache.js";
import type { SemanticCache } from "../cache/semantic-cache.js";
import type { SessionMemory } from "../memory/session-memory.js";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("../providers/shared.js", () => ({ fetchSearchHtml: fetchMock }));
const locale = { market: "tr-TR", acceptLanguage: "tr-TR,tr;q=0.9,en;q=0.8" };
const empty =
  '<main><div>No search results found. Try different search terms, or spelling variations. The search engine currently only supports queries in the English language.</div><h1 class="sr-only">Results</h1></main>';
const result = [{ title: "Synthetic", url: "https://example.org/", snippet: "test", source: "bing" }];
beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(empty);
});

it("advertises boolean cache-hit metadata in the serialized MCP output contract", () => {
  const validate = new AjvJsonSchemaValidator().getValidator(JSON.parse(JSON.stringify(WEB_SEARCH_OUTPUT_SCHEMA)));
  const attempt = { provider: "marginalia", status: "empty", resultCount: 0, durationMs: 0, cachedEmpty: true };
  expect(validate({ query: "synthetic", providerAttempts: [attempt] }).valid).toBe(true);
  expect(validate({ query: "synthetic", providerAttempts: [{ ...attempt, cachedEmpty: "true" }] }).valid).toBe(false);
});

it("reuses exact empty results without extending TTL, then refetches at expiry", async () => {
  let now = 0;
  const provider = createMarginaliaProvider({ now: () => now });
  await provider.execute("synthetic", locale);
  now = 119999;
  expect(provider.hasCachedEmpty?.("synthetic", locale)).toBe(true);
  await provider.execute("synthetic", locale);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  now = 120000;
  await provider.execute("synthetic", locale);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("isolates exact query, every locale field and provider instance", async () => {
  const provider = createMarginaliaProvider();
  await provider.execute("Synthetic", locale);
  expect(provider.hasCachedEmpty?.("synthetic", locale)).toBe(false);
  expect(provider.hasCachedEmpty?.("Synthetic", { ...locale, market: "en-US" })).toBe(false);
  expect(provider.hasCachedEmpty?.("Synthetic", { ...locale, acceptLanguage: "tr" })).toBe(false);
  expect(createMarginaliaProvider().hasCachedEmpty?.("Synthetic", locale)).toBe(false);
});

it.each([
  "",
  '<main><h1 class="sr-only">Results</h1><p>Unknown response</p></main>',
  '<main><h1 class="sr-only">Results</h1><script>No search results found.</script></main>',
  "<main>No search results found.</main>",
  "<h1>Wait A Moment</h1>",
])("rejects unknown or challenge markup rather than caching it: %s", async (html) => {
  fetchMock.mockResolvedValue(html);
  const provider = createMarginaliaProvider();
  await expect(provider.execute("synthetic", locale)).rejects.toThrow();
  expect(provider.hasCachedEmpty?.("synthetic", locale)).toBe(false);
});

it("does not cache errors, positive results or caller cancellation", async () => {
  const provider = createMarginaliaProvider();
  fetchMock.mockRejectedValueOnce(new Error("synthetic transport failure"));
  await expect(provider.execute("synthetic", locale)).rejects.toThrow();
  expect(provider.hasCachedEmpty?.("synthetic", locale)).toBe(false);
  fetchMock.mockResolvedValueOnce('<main><h2><a href="https://example.org/">Synthetic</a></h2></main>');
  expect((await provider.execute("synthetic", locale)).length).toBe(1);
  expect(provider.hasCachedEmpty?.("synthetic", locale)).toBe(false);
  await provider.execute("synthetic", locale);
  const controller = new AbortController();
  controller.abort();
  await expect(provider.execute("synthetic", locale, controller.signal)).rejects.toThrow("cancelled");
});

it("bounds entries and cache clearing invalidates an in-flight empty response", async () => {
  const provider = createMarginaliaProvider();
  for (let i = 0; i < 129; i++) await provider.execute(`synthetic-${i}`, locale);
  expect(provider.hasCachedEmpty?.("synthetic-0", locale)).toBe(false);
  expect(provider.hasCachedEmpty?.("synthetic-128", locale)).toBe(true);
  let finish!: (html: string) => void;
  fetchMock.mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  const pending = provider.execute("in-flight", locale);
  provider.clearCachedEmpty?.();
  finish(empty);
  await pending;
  expect(provider.hasCachedEmpty?.("in-flight", locale)).toBe(false);
  expect(provider.hasCachedEmpty?.("synthetic-128", locale)).toBe(false);
});

it("reports a cache hit, preserves fallback order, skips invocation pacing, and leaves health neutral", async () => {
  const provider = createMarginaliaProvider();
  const bing = vi.fn(async () => result);
  const sleep = vi.fn(async () => {});
  const measured = await runProviderBaseline({
    providers: [provider, { name: "bing", execute: bing }],
    queries: [{ query: "synthetic", locale: "tr" }],
    repeats: 2,
    mode: "fallback",
    delayMs: 1500,
    maxAttempts: 4,
    sleep,
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(bing).toHaveBeenCalledTimes(2);
  expect(sleep).toHaveBeenCalledTimes(2);
  expect(measured.attempts.map((x) => [x.provider, x.status, x.cachedEmpty ?? false])).toEqual([
    ["marginalia", "empty", false],
    ["bing", "ok", false],
    ["marginalia", "empty", true],
    ["bing", "ok", false],
  ]);
  const tracker = new ProviderHealthTracker();
  const attempts: ProviderAttempt[] = [];
  await executeProviderSearch({
    providers: [provider],
    query: "synthetic",
    locale: resolveBenchmarkLocale("synthetic", "tr"),
    strategy: "fallback",
    healthTracker: tracker,
    onAttempt: (a) => attempts.push(a),
  });
  expect(attempts[0]?.cachedEmpty).toBe(true);
  expect(tracker.getSnapshot("marginalia").recentAttempts).toBe(0);
});

it.each(["cache", "all", "memory"])(
  "invalidates local provider entries only for the supported %s target",
  async (target) => {
    const provider = createMarginaliaProvider();
    await provider.execute("synthetic", locale);
    const clear = createClearCacheHandler({
      cache: () => ({ clearSearchCache: async () => {} }) as unknown as SemanticCache,
      sessionMemory: () => ({ clear: () => 0 }) as unknown as SessionMemory,
      providers: () => [provider],
    });
    await clear({ target });
    expect(provider.hasCachedEmpty?.("synthetic", locale)).toBe(target === "memory");
  },
);

it("enables per-instance local caches and disables query reuse for shared hosted providers", () => {
  expect(buildProviders(["marginalia"])[0]?.hasCachedEmpty).toBeTypeOf("function");
  expect(buildProviders(["marginalia"], { cacheEmptyResults: false })[0]?.hasCachedEmpty).toBeUndefined();
});

it("validates a clean empty response even for direct adapter calls", async () => {
  expect(await searchMarginalia("synthetic", locale)).toEqual([]);
});

it("does not retain emptiness caused by a result filter and does not bypass half-open admission", async () => {
  const provider = createMarginaliaProvider();
  fetchMock.mockResolvedValueOnce('<main><h2><a href="https://example.org/">Synthetic</a></h2></main>');
  const tracker = new ProviderHealthTracker();
  await executeProviderSearch({
    providers: [provider],
    query: "synthetic",
    locale,
    strategy: "fallback",
    healthTracker: tracker,
    resultFilter: () => [],
  });
  expect(provider.hasCachedEmpty?.("synthetic", locale)).toBe(false);
  await provider.execute("synthetic", locale);
  let now = 0;
  const probing = new ProviderHealthTracker({ now: () => now, baseBackoffMs: 100 });
  probing.recordChallenge("marginalia");
  now = 100;
  const attempts: ProviderAttempt[] = [];
  await executeProviderSearch({
    providers: [provider],
    query: "synthetic",
    locale,
    strategy: "fallback",
    healthTracker: probing,
    onAttempt: (a) => attempts.push(a),
  });
  expect(attempts[0]?.cachedEmpty).toBe(true);
  expect(probing.getSnapshot("marginalia")).toMatchObject({ state: "half-open", available: true, recentFailures: 1 });
  expect(probing.tryAcquire("marginalia")).toBe(true);
  const blocked: ProviderAttempt[] = [];
  await executeProviderSearch({
    providers: [provider],
    query: "synthetic",
    locale,
    strategy: "fallback",
    healthTracker: probing,
    onAttempt: (a) => blocked.push(a),
  });
  expect(blocked[0]?.status).toBe("backoff");
  expect(blocked[0]?.cachedEmpty).toBeUndefined();
});
