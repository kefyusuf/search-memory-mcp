import { describe, expect, it, vi } from "vitest";
import { SemanticCache } from "../cache/semantic-cache.js";
import type { SearchResultItem } from "../cache/types.js";
import { ProviderHealthTracker } from "../providers/health.js";
import type { SearchProvider } from "../providers/base.js";
import { TokenBucket } from "../rate-limiter.js";
import { createSearchHandler, SearchTraceHistory, type SearchToolDeps } from "../tools/search.js";
import { createStatusHandler } from "../tools/status.js";
import { UNTRUSTED_NOTICE } from "../security/untrusted.js";
import { InMemoryVectorStore } from "./helpers.js";

const hit = (url: string): SearchResultItem => ({ title: `Title ${url}`, url, snippet: "snippet", source: "mock" });
const text = (result: { content: Array<{ text: string }> }) => result.content[0].text;

function deps(overrides: Partial<SearchToolDeps> = {}): SearchToolDeps {
  const cache = new SemanticCache(
    { getEmbedding: async () => [], isAvailable: () => false },
    new InMemoryVectorStore(),
  );
  vi.spyOn(cache, "reRankResults").mockImplementation(async (_query, results, limit) => results.slice(0, limit));
  const providers: SearchProvider[] = [
    { name: "mock", execute: async () => [hit("https://a.example/1"), hit("https://b.example/2")] },
  ];
  return {
    searchLimiter: new TokenBucket({ maxTokens: 100, refillRatePerSecond: 0 }),
    cache: () => cache,
    providers: () => providers,
    healthTracker: () => new ProviderHealthTracker(),
    intentDetector: { detect: async () => ({ intent: "general", source: "heuristic" }) },
    crossLingual: null,
    reranker: null,
    fetchPage: async () => null,
    traces: new SearchTraceHistory(),
    ...overrides,
  };
}

describe("web_search handler", () => {
  it("returns ranked results and records a trace", async () => {
    const traces = new SearchTraceHistory();
    const search = createSearchHandler(deps({ traces }));
    const result = await search({ query: "example", max_results: 1 });
    expect(result.isError).toBeUndefined();
    expect(text(result)).toContain("https://a.example/1");
    expect(text(result)).not.toContain("https://b.example/2");
    expect(traces.recent()).toEqual([
      expect.objectContaining({ query: "example", cache: "miss", strategy: "fallback", resultCount: 1 }),
    ]);
  });

  it("returns structured JSON when requested", async () => {
    const search = createSearchHandler(deps());
    const parsed = JSON.parse(text(await search({ query: "example", format: "json" })));
    expect(parsed).toMatchObject({
      query: "example",
      results: [{ url: "https://a.example/1" }, { url: "https://b.example/2" }],
    });
  });

  it("explains empty and domain-filtered results", async () => {
    const empty = createSearchHandler(deps({ providers: () => [{ name: "mock", execute: async () => [] }] }));
    const none = await empty({ query: "example" });
    expect(none.isError).toBe(true);
    expect(text(none)).toMatch(/^Web search is currently unavailable/);

    const filtered = await createSearchHandler(deps())({ query: "example", domain: "c.example" });
    expect(text(filtered)).toBe(
      'No results matched the domain filter "c.example". Try a broader search or fetch_content with a direct URL.',
    );
  });

  it("enforces the search rate limit before validating input", async () => {
    const search = createSearchHandler(
      deps({ searchLimiter: new TokenBucket({ maxTokens: 0, refillRatePerSecond: 0 }) }),
    );
    const result = await search({ query: "" });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/^Rate limit exceeded: web_search allows 10 requests per minute/);
  });

  it("answers deep searches from fetched pages", async () => {
    const search = createSearchHandler(
      deps({
        fetchPage: async (url) => ({
          url,
          title: "Doc",
          content: "Example answers explain the example topic in detail.",
        }),
      }),
    );
    const result = await search({ query: "example topic", deep: true });
    expect(text(result)).toContain("https://a.example/1");
  });

  it("marks untrusted deep-answer JSON output with a data notice", async () => {
    const search = createSearchHandler(
      deps({
        fetchPage: async (url) => ({
          url,
          title: "Doc",
          content: "Example answers explain the example topic in detail.",
        }),
      }),
    );
    const result = await search({ query: "example topic", deep: true, format: "json" });
    expect(result.structuredContent).toMatchObject({ untrustedContentNotice: UNTRUSTED_NOTICE });
  });

  it("appends a repeat-query note to text output when results come from cache", async () => {
    const cache = new SemanticCache(
      { getEmbedding: async () => [], isAvailable: () => false },
      new InMemoryVectorStore(),
    );
    vi.spyOn(cache, "get").mockResolvedValue([hit("https://a.example/1")]);
    const search = createSearchHandler(deps({ cache: () => cache }));

    const textResult = await search({ query: "example" });
    expect(text(textResult)).toContain("this exact query was answered before");

    // The machine-readable payload stays clean: the note lives only in text.
    const jsonResult = await search({ query: "example", format: "json" });
    expect(text(jsonResult)).not.toContain("this exact query was answered before");
  });

  it("falls back past providers that ignore site: in fallback strategy", async () => {
    const first = {
      name: "first",
      execute: vi.fn(async () => [hit("https://unrelated.example/page")]),
    };
    const second = {
      name: "second",
      execute: vi.fn(async () => [hit("https://react.dev/hooks")]),
    };
    const search = createSearchHandler(deps({ providers: () => [first, second] }));

    const result = await search({ query: "hooks", domain: "react.dev", strategy: "fallback", format: "json" });
    expect(result.isError).toBeUndefined();
    expect(first.execute).toHaveBeenCalledTimes(1);
    expect(second.execute).toHaveBeenCalledTimes(1);
    expect(JSON.parse(text(result)).results.map((r: SearchResultItem) => r.url)).toEqual(["https://react.dev/hooks"]);
  });

  it("ranks results before selecting deep fetch URLs and uses CrossEncoderReranker on 0-page fallback", async () => {
    const fetchedUrls: string[] = [];
    const scorer = vi.fn(async (_query: string, texts: string[]) =>
      texts.map((entry) => (entry.includes("best") ? 0.99 : entry.includes("second") ? 0.8 : 0.1)),
    );
    const reranker = { asScorer: () => scorer } as unknown as SearchToolDeps["reranker"];
    const providers: SearchProvider[] = [
      {
        name: "mock",
        execute: async () => [
          { title: "noise 1", url: "https://a.example/noise-1", snippet: "irrelevant", source: "mock" },
          { title: "noise 2", url: "https://a.example/noise-2", snippet: "irrelevant", source: "mock" },
          { title: "best match", url: "https://a.example/best", snippet: "best answer", source: "mock" },
          { title: "second match", url: "https://a.example/second", snippet: "second answer", source: "mock" },
        ],
      },
    ];

    const search = createSearchHandler(
      deps({
        providers: () => providers,
        reranker,
        fetchPage: async (url) => {
          fetchedUrls.push(url);
          return null;
        },
      }),
    );

    const result = await search({ query: "best answer", deep: true, max_results: 3, format: "json" });
    expect(fetchedUrls).toEqual(["https://a.example/best", "https://a.example/second"]);
    expect(scorer).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(text(result));
    expect(payload.results.map((r: SearchResultItem) => r.url)).toEqual([
      "https://a.example/best",
      "https://a.example/second",
      "https://a.example/noise-1",
    ]);
  });

  it("executes expand_query variants concurrently", async () => {
    let active = 0;
    let maxActive = 0;
    const providers: SearchProvider[] = [
      {
        name: "mock",
        execute: async (query) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await new Promise((resolve) => setTimeout(resolve, 25));
          active -= 1;
          return [hit(`https://a.example/${encodeURIComponent(query)}`)];
        },
      },
    ];

    const search = createSearchHandler(deps({ providers: () => providers }));
    await search({ query: "db backup", expand_query: true, format: "json" });
    expect(maxActive).toBeGreaterThan(1);
  });

  it("starts the filters trace stage before ending it", async () => {
    const { SearchTrace } = await import("../observability/search-trace.js");
    const startSpy = vi.spyOn(SearchTrace.prototype, "startStage");
    const search = createSearchHandler(deps());
    await search({ query: "example" });
    expect(startSpy).toHaveBeenCalledWith("filters");
    startSpy.mockRestore();
  });
});

describe("SearchTraceHistory", () => {
  it("keeps the newest entries up to its limit", () => {
    const history = new SearchTraceHistory(2);
    for (const query of ["a", "b", "c"])
      history.push({ query, totalMs: 1, cache: "miss", strategy: "fallback", resultCount: 0 });
    expect(history.recent().map((entry) => entry.query)).toEqual(["c", "b"]);
  });
});

describe("server_status handler", () => {
  it("reports provider health, stores and configuration", async () => {
    const status = createStatusHandler({
      providers: () => [{ name: "mock", execute: async () => [] }],
      healthTracker: () => new ProviderHealthTracker(),
      cacheStats: () => ({ contentCount: 1, vectorCount: 2 }),
      knowledgeStats: () => ({ docCount: 0, chunkCount: 0, vectorCount: 0 }),
      memoryStats: () => ({ count: 0, sessions: 0 }),
      graphStats: () => ({ entityCount: 0, docCount: 0, linkCount: 0 }),
      traces: new SearchTraceHistory(),
      browserRunning: () => false,
      crosslingualEnabled: false,
      rerankerEnabled: true,
      fetchWaitUntil: "networkidle",
      cacheDbPath: "test.db",
      startedAt: Date.now() - 5_000,
    });
    const parsed = JSON.parse(text(await status()));
    expect(parsed).toMatchObject({
      providers: [{ name: "mock", available: true }],
      cache: { contentCount: 1, vectorCount: 2 },
      browser: "idle",
      crosslingual: "disabled",
      config: { searchProviders: ["mock"], reranker: "enabled", cacheDbPath: "test.db", fetchWaitUntil: "networkidle" },
    });
    expect(parsed.uptime_seconds).toBeGreaterThanOrEqual(5);
  });
});
