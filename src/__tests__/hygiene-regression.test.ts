import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SEMANTIC_SIMILARITY_THRESHOLD, resolveSemanticSimilarityThreshold } from "../cache/semantic-cache.js";
import { WebSearchServer } from "../index.js";
import { extractSiteFilter } from "../providers/api-query.js";
import { ROUTING_PROFILE_VERSION, ROUTING_PROFILES } from "../search/profiles.js";
import { TOOL_DEFINITIONS } from "../tools/definitions.js";
import {
  CLEAR_CACHE_OUTPUT_SCHEMA,
  FIND_RELATED_OUTPUT_SCHEMA,
  FORGET_DOCUMENT_OUTPUT_SCHEMA,
  FORGET_OUTPUT_SCHEMA,
  INDEX_URL_OUTPUT_SCHEMA,
  INGEST_DOCUMENT_OUTPUT_SCHEMA,
  LIST_INDEX_OUTPUT_SCHEMA,
  RECALL_OUTPUT_SCHEMA,
  REMEMBER_OUTPUT_SCHEMA,
  RESEARCH_OUTPUT_SCHEMA,
  SEARCH_INDEX_OUTPUT_SCHEMA,
  SERVER_STATUS_OUTPUT_SCHEMA,
  WEB_SEARCH_OUTPUT_SCHEMA,
} from "../tools/output-schemas.js";

describe("WebSearchServer lifecycle (#198)", () => {
  it("removes process signal listeners and closes cleanly via close() and Symbol.asyncDispose", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ws-lifecycle-"));
    vi.stubEnv("CACHE_DB_PATH", join(dir, "cache.db"));
    const beforeSigint = process.listenerCount("SIGINT");
    const beforeSigterm = process.listenerCount("SIGTERM");
    const beforeSighup = process.listenerCount("SIGHUP");

    try {
      const server = new WebSearchServer();
      expect(process.listenerCount("SIGINT")).toBe(beforeSigint + 1);
      expect(process.listenerCount("SIGTERM")).toBe(beforeSigterm + 1);
      expect(process.listenerCount("SIGHUP")).toBe(beforeSighup + 1);

      await server.close();
      // Idempotent second close must not throw.
      await server[Symbol.asyncDispose]();

      expect(process.listenerCount("SIGINT")).toBe(beforeSigint);
      expect(process.listenerCount("SIGTERM")).toBe(beforeSigterm);
      expect(process.listenerCount("SIGHUP")).toBe(beforeSighup);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("ROUTING_PROFILES (#198)", () => {
  it("defines expected strategy and provider preference ordering for every intent", () => {
    expect(ROUTING_PROFILE_VERSION).toBe("v3");
    expect(Object.keys(ROUTING_PROFILES).sort()).toEqual([
      "commercial",
      "general",
      "local",
      "navigational",
      "news",
      "research",
      "shopping",
      "technical",
    ]);
    expect(ROUTING_PROFILES.general.preserveConfiguredOrder).toBe(true);
    expect(ROUTING_PROFILES.news.preference[0]).toBe("tavily");
    expect(ROUTING_PROFILES.research.preference[0]).toBe("exa");
    for (const [intent, profile] of Object.entries(ROUTING_PROFILES)) {
      if (intent === "general") continue;
      const marginaliaIdx = profile.preference.indexOf("marginalia");
      const bingIdx = profile.preference.indexOf("bing");
      const googleIdx = profile.preference.indexOf("google");
      expect(marginaliaIdx).toBeGreaterThanOrEqual(0);
      expect(marginaliaIdx).toBeLessThan(bingIdx);
      expect(marginaliaIdx).toBeLessThan(googleIdx);
    }
  });
});

describe("extractSiteFilter (#198)", () => {
  it("extracts trailing site: filter case-insensitively and preserves base query", () => {
    expect(extractSiteFilter("postgres pooling site:postgresql.org")).toEqual({
      query: "postgres pooling",
      includeDomain: "postgresql.org",
    });
    expect(extractSiteFilter("rust lifetimes SITE:doc.rust-lang.org  ")).toEqual({
      query: "rust lifetimes",
      includeDomain: "doc.rust-lang.org",
    });
    expect(extractSiteFilter("site:example.com")).toEqual({
      query: "",
      includeDomain: "example.com",
    });
    expect(extractSiteFilter("plain query without filter")).toEqual({
      query: "plain query without filter",
    });
    // Mid-query site: token is not a trailing search.ts filter.
    expect(extractSiteFilter("site:a.com something else")).toEqual({
      query: "site:a.com something else",
    });
  });
});

describe("output-schemas agreement (#198)", () => {
  it("ensures every exported output schema has valid required keys and matches TOOL_DEFINITIONS", () => {
    const schemas = [
      WEB_SEARCH_OUTPUT_SCHEMA,
      RESEARCH_OUTPUT_SCHEMA,
      SEARCH_INDEX_OUTPUT_SCHEMA,
      SERVER_STATUS_OUTPUT_SCHEMA,
      REMEMBER_OUTPUT_SCHEMA,
      RECALL_OUTPUT_SCHEMA,
      FORGET_OUTPUT_SCHEMA,
      INGEST_DOCUMENT_OUTPUT_SCHEMA,
      INDEX_URL_OUTPUT_SCHEMA,
      LIST_INDEX_OUTPUT_SCHEMA,
      FIND_RELATED_OUTPUT_SCHEMA,
      FORGET_DOCUMENT_OUTPUT_SCHEMA,
      CLEAR_CACHE_OUTPUT_SCHEMA,
    ];
    for (const schema of schemas) {
      expect(schema.type).toBe("object");
      const propKeys = new Set(Object.keys(schema.properties));
      for (const req of schema.required) {
        expect(propKeys.has(req)).toBe(true);
      }
    }
    const defsWithOutput = TOOL_DEFINITIONS.filter((def) => def.outputSchema !== undefined);
    expect(defsWithOutput.length).toBe(schemas.length);
  });
});

describe("resolveSemanticSimilarityThreshold (#198)", () => {
  it("uses default 0.75 and validates SEMANTIC_CACHE_THRESHOLD env overrides", () => {
    expect(DEFAULT_SEMANTIC_SIMILARITY_THRESHOLD).toBe(0.75);
    expect(resolveSemanticSimilarityThreshold(undefined)).toBe(0.75);
    expect(resolveSemanticSimilarityThreshold("0.82")).toBe(0.82);
    expect(resolveSemanticSimilarityThreshold("0")).toBe(0.75);
    expect(resolveSemanticSimilarityThreshold("1.5")).toBe(0.75);
    expect(resolveSemanticSimilarityThreshold("not-a-number")).toBe(0.75);
  });
});
