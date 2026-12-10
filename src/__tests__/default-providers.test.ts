import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSearchServer } from "../index.js";
import { createLocalRequestContext } from "../runtime/request-context.js";

async function configuredProviders(): Promise<string[]> {
  vi.stubEnv("CACHE_DB_PATH", ":memory:");
  const server = new WebSearchServer();
  try {
    const result = await server.callTool("server_status", {}, createLocalRequestContext());
    const structured = "structuredContent" in result ? result.structuredContent : undefined;
    return (structured as { config: { searchProviders: string[] } }).config.searchProviders;
  } finally {
    await server.close();
  }
}

describe("default search providers", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses duckduckgo, marginalia and bing without configuration", async () => {
    vi.stubEnv("SEARCH_PROVIDERS", "");
    vi.stubEnv("BRAVE_SEARCH_API_KEY", "");
    expect(await configuredProviders()).toEqual(["duckduckgo", "marginalia", "bing"]);
  });

  it("puts the Brave Search API first when a key is set", async () => {
    vi.stubEnv("SEARCH_PROVIDERS", "");
    vi.stubEnv("BRAVE_SEARCH_API_KEY", "key");
    expect(await configuredProviders()).toEqual(["brave", "duckduckgo", "marginalia", "bing"]);
  });

  it("keeps an explicit SEARCH_PROVIDERS order", async () => {
    vi.stubEnv("SEARCH_PROVIDERS", "duckduckgo");
    vi.stubEnv("BRAVE_SEARCH_API_KEY", "key");
    expect(await configuredProviders()).toEqual(["duckduckgo"]);
  });

  it("keeps tavily when configured with its key", async () => {
    vi.stubEnv("SEARCH_PROVIDERS", "tavily,duckduckgo");
    vi.stubEnv("TAVILY_API_KEY", "key");
    expect(await configuredProviders()).toEqual(["tavily", "duckduckgo"]);
  });

  it("drops tavily from SEARCH_PROVIDERS when the key is missing", async () => {
    vi.stubEnv("SEARCH_PROVIDERS", "tavily,duckduckgo");
    vi.stubEnv("TAVILY_API_KEY", "");
    expect(await configuredProviders()).toEqual(["duckduckgo"]);
  });

  it("does not add key-backed providers to the default order", async () => {
    vi.stubEnv("SEARCH_PROVIDERS", "");
    vi.stubEnv("BRAVE_SEARCH_API_KEY", "");
    vi.stubEnv("TAVILY_API_KEY", "key");
    vi.stubEnv("EXA_API_KEY", "key");
    expect(await configuredProviders()).toEqual(["duckduckgo", "marginalia", "bing"]);
  });
});
