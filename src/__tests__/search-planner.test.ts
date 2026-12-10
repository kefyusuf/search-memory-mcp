import { describe, expect, it } from "vitest";
import { planSearch } from "../search/planner.js";

const all = ["duckduckgo", "bing", "brave", "google"];

describe("search planner", () => {
  it.each([
    ["technical", "aggregate", ["brave", "duckduckgo"], ["bing", "google"]],
    ["research", "aggregate", ["duckduckgo", "brave", "bing"], ["google"]],
    ["news", "aggregate", ["duckduckgo", "brave", "bing"], ["google"]],
    ["commercial", "aggregate", ["brave", "duckduckgo", "bing"], ["google"]],
    ["shopping", "aggregate", ["duckduckgo", "brave"], ["bing", "google"]],
    ["local", "aggregate", ["duckduckgo", "brave"], ["bing", "google"]],
  ] as const)("plans %s intent", (intent, strategy, primary, fallback) => {
    expect(planSearch({ intent, configuredProviderNames: all })).toEqual({
      intent,
      strategy,
      primaryProviderNames: primary,
      fallbackProviderNames: fallback,
      profileVersion: "v3",
    });
  });

  it("orders navigational fallback by profile preference", () => {
    expect(
      planSearch({
        intent: "navigational",
        configuredProviderNames: all,
      }),
    ).toEqual({
      intent: "navigational",
      strategy: "fallback",
      primaryProviderNames: ["duckduckgo", "brave", "bing", "google"],
      fallbackProviderNames: [],
      profileVersion: "v3",
    });
  });

  it("preserves configured order for general fallback", () => {
    expect(
      planSearch({
        intent: "general",
        configuredProviderNames: ["bing", "duckduckgo", "google"],
      }),
    ).toEqual({
      intent: "general",
      strategy: "fallback",
      primaryProviderNames: ["bing", "duckduckgo", "google"],
      fallbackProviderNames: [],
      profileVersion: "v3",
    });
  });

  it("intersects preferences with the configured-provider allowlist", () => {
    expect(
      planSearch({
        intent: "technical",
        configuredProviderNames: ["duckduckgo", "bing"],
      }),
    ).toEqual({
      intent: "technical",
      strategy: "aggregate",
      primaryProviderNames: ["duckduckgo", "bing"],
      fallbackProviderNames: [],
      profileVersion: "v3",
    });
  });

  it("leads news with tavily when it is configured", () => {
    expect(
      planSearch({
        intent: "news",
        configuredProviderNames: ["tavily", "duckduckgo", "bing"],
      }),
    ).toEqual({
      intent: "news",
      strategy: "aggregate",
      primaryProviderNames: ["tavily", "duckduckgo", "bing"],
      fallbackProviderNames: [],
      profileVersion: "v3",
    });
  });

  it("leads research with exa and tavily when they are configured", () => {
    expect(
      planSearch({
        intent: "research",
        configuredProviderNames: ["exa", "tavily", "duckduckgo"],
      }),
    ).toEqual({
      intent: "research",
      strategy: "aggregate",
      primaryProviderNames: ["exa", "tavily", "duckduckgo"],
      fallbackProviderNames: [],
      profileVersion: "v3",
    });
  });

  it("orders marginalia ahead of bing and google across v3 profiles", () => {
    for (const intent of [
      "technical",
      "research",
      "news",
      "commercial",
      "shopping",
      "local",
      "navigational",
    ] as const) {
      const plan = planSearch({
        intent,
        configuredProviderNames: ["duckduckgo", "marginalia", "bing", "google"],
      });
      const ordered = [...plan.primaryProviderNames, ...plan.fallbackProviderNames];
      expect(ordered.indexOf("marginalia")).toBeGreaterThan(-1);
      expect(ordered.indexOf("marginalia")).toBeLessThan(ordered.indexOf("bing"));
      expect(ordered.indexOf("marginalia")).toBeLessThan(ordered.indexOf("google"));
    }
  });

  it("deduplicates configured provider names deterministically", () => {
    expect(
      planSearch({
        intent: "technical",
        configuredProviderNames: ["bing", "bing", "duckduckgo"],
      }).primaryProviderNames,
    ).toEqual(["duckduckgo", "bing"]);
  });
});
