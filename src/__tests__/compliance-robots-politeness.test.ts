import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SemanticCache } from "../cache/semantic-cache.js";
import { SQLiteVectorStore } from "../cache/sqlite-store.js";
import { ContentFetcher } from "../fetch-module.js";
import { ProviderHealthTracker } from "../providers/health.js";
import { BROWSER_USER_AGENT } from "../providers/shared.js";
import { HostCooldownTracker, parseRetryAfterMs } from "../security/politeness.js";
import { parseRobotsTxt, RobotsChecker } from "../security/robots.js";

describe("#190 compliance: robots.txt, Retry-After, probing, UA consistency, and ToS disclosure", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("parses RFC 9309 robots.txt rules with specific user-agent precedence and longest-match Allow/Disallow", () => {
    const robots = [
      "User-agent: *",
      "Disallow: /private/",
      "Allow: /private/public-page",
      "Disallow: /admin$",
      "",
      "User-agent: SearchMemoryMCP",
      "Disallow: /only-for-bot/",
    ].join("\n");

    // Specific group overrides wildcard group per RFC 9309.
    const botRules = parseRobotsTxt(robots, ["SearchMemoryMCP"]);
    expect(botRules.isAllowed("/only-for-bot/doc")).toBe(false);
    expect(botRules.isAllowed("/private/secret")).toBe(true);

    // Wildcard group applies longest-match precedence and $ end anchor.
    const wildcardRules = parseRobotsTxt(robots, ["OtherBot"]);
    expect(wildcardRules.isAllowed("/private/secret")).toBe(false);
    expect(wildcardRules.isAllowed("/private/public-page")).toBe(true);
    expect(wildcardRules.isAllowed("/admin")).toBe(false);
    expect(wildcardRules.isAllowed("/admin/sub")).toBe(true);
  });

  it("caches robots.txt fetches per origin and blocks disallowed URLs in ContentFetcher", async () => {
    let robotsFetches = 0;
    const checker = new RobotsChecker({
      fetchRobots: async () => {
        robotsFetches += 1;
        return { status: 200, text: "User-agent: *\nDisallow: /secret/\n" };
      },
    });

    expect(await checker.isAllowed("https://example.com/secret/page")).toBe(false);
    expect(await checker.isAllowed("https://example.com/public/page")).toBe(true);
    expect(robotsFetches).toBe(1);

    const store = new SQLiteVectorStore(":memory:", { useNativeVectors: false });
    const cache = new SemanticCache({ getEmbedding: async () => [], isAvailable: () => false }, store);
    let browserCalled = false;
    const fetcher = new ContentFetcher({
      cache,
      acquireBrowserContext: async () => {
        browserCalled = true;
        throw new Error("should not launch browser for robots-disallowed URL");
      },
      fetchWaitUntil: "domcontentloaded",
      respectRobotsTxt: true,
      robotsChecker: checker,
    });
    vi.spyOn(
      fetcher as unknown as { isFetchUrlAllowed: () => Promise<boolean> },
      "isFetchUrlAllowed",
    ).mockResolvedValue(true);

    const result = await fetcher.fetchContent("https://example.com/secret/page", true);
    expect(result).toEqual({ kind: "error", reason: "blocked_url" });
    expect(browserCalled).toBe(false);
    store.close();
  });

  it("parses Retry-After delta-seconds and HTTP-date headers and enforces per-host and provider cooldowns", () => {
    const now = Date.UTC(2026, 9, 21, 7, 28, 0);
    expect(parseRetryAfterMs("120", now)).toBe(120_000);
    expect(parseRetryAfterMs("Wed, 21 Oct 2026 07:30:00 GMT", now)).toBe(120_000);
    expect(parseRetryAfterMs("invalid", now)).toBeNull();
    expect(parseRetryAfterMs(null, now)).toBeNull();

    let clock = 1_000;
    const cooldowns = new HostCooldownTracker({ now: () => clock });
    expect(cooldowns.isCoolingDown("example.com")).toBe(false);
    cooldowns.setCooldown("example.com", 5_000);
    expect(cooldowns.isCoolingDown("example.com")).toBe(true);
    clock += 5_001;
    expect(cooldowns.isCoolingDown("example.com")).toBe(false);

    const health = new ProviderHealthTracker({ now: () => clock });
    health.recordRateLimit("bing", 45_000);
    expect(health.isAvailable("bing")).toBe(false);
    expect(health.getSnapshot("bing").backoffRemainingMs).toBeGreaterThanOrEqual(44_000);
  });

  it("uses consistent User-Agent between HTTP and Playwright and discloses scraping ToS risk in README and SECURITY.md", () => {
    const browserManagerSrc = readFileSync("src/runtime/browser-manager.ts", "utf8");
    expect(browserManagerSrc).toContain("BROWSER_USER_AGENT");
    expect(browserManagerSrc).not.toContain("Chrome/122");
    expect(BROWSER_USER_AGENT).toContain("Chrome/125");

    const readme = readFileSync("README.md", "utf8");
    expect(readme).toMatch(/Terms of Service|ToS/i);
    expect(readme).toContain("RESPECT_ROBOTS_TXT");

    const security = readFileSync("SECURITY.md", "utf8");
    expect(security).toMatch(/Terms of Service|ToS/i);
  });
});
