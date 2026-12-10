import { LRUCache } from "lru-cache";
import { combineTimeoutSignal } from "../runtime/request-context.js";
import { SERVER_VERSION } from "../version.js";
import { guardedHttpFetch } from "./guarded-fetch.js";

export const PRODUCT_USER_AGENT = `SearchMemoryMCP/${SERVER_VERSION} (+https://github.com/kefyusuf/search-memory-mcp)`;

const MAX_ROBOTS_BYTES = 512 * 1024;
const ROBOTS_TIMEOUT_MS = 5_000;
const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000;

type RobotsRule = {
  allow: boolean;
  pattern: string;
  regex: RegExp;
};

export type RobotsRuleset = {
  isAllowed(pathnameWithSearch: string): boolean;
};

function compileRobotsPattern(rawPattern: string): RegExp {
  const endAnchored = rawPattern.endsWith("$");
  const body = endAnchored ? rawPattern.slice(0, -1) : rawPattern;
  const escaped = body.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}${endAnchored ? "$" : ""}`);
}

/**
 * RFC 9309 robots.txt parser. Matches the most specific User-agent group
 * (falling back to `*`), then applies longest-match Allow/Disallow precedence
 * with Allow winning ties.
 */
export function parseRobotsTxt(body: string, userAgents: readonly string[] = ["SearchMemoryMCP"]): RobotsRuleset {
  const normalizedAgents = userAgents.map((ua) => ua.trim().toLowerCase()).filter(Boolean);
  const groups: Array<{ agents: string[]; rules: RobotsRule[] }> = [];
  let current: { agents: string[]; rules: RobotsRule[] } | null = null;
  let sawRuleInCurrent = false;

  for (const rawLine of body.split(/\r?\n/)) {
    const commentIndex = rawLine.indexOf("#");
    const line = (commentIndex >= 0 ? rawLine.slice(0, commentIndex) : rawLine).trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (field === "user-agent") {
      if (!current || sawRuleInCurrent) {
        current = { agents: [], rules: [] };
        groups.push(current);
        sawRuleInCurrent = false;
      }
      if (value) current.agents.push(value.toLowerCase());
      continue;
    }

    if (!current || (field !== "allow" && field !== "disallow")) continue;
    sawRuleInCurrent = true;
    // Empty Disallow means allow all (RFC 9309 §2.2.2).
    if (!value) continue;
    current.rules.push({
      allow: field === "allow",
      pattern: value,
      regex: compileRobotsPattern(value),
    });
  }

  let matchedRules: RobotsRule[] = [];
  const specificRules = groups
    .filter((g) => g.agents.some((agent) => agent !== "*" && normalizedAgents.some((ua) => ua.includes(agent))))
    .flatMap((g) => g.rules);
  if (specificRules.length > 0) {
    matchedRules = specificRules;
  } else {
    matchedRules = groups.filter((g) => g.agents.includes("*")).flatMap((g) => g.rules);
  }

  return {
    isAllowed(pathnameWithSearch: string): boolean {
      const target = pathnameWithSearch.startsWith("/") ? pathnameWithSearch : `/${pathnameWithSearch}`;
      let best: RobotsRule | null = null;
      for (const rule of matchedRules) {
        if (!rule.regex.test(target)) continue;
        if (
          !best ||
          rule.pattern.length > best.pattern.length ||
          (rule.pattern.length === best.pattern.length && rule.allow && !best.allow)
        ) {
          best = rule;
        }
      }
      return best ? best.allow : true;
    },
  };
}

const ALLOW_ALL: RobotsRuleset = { isAllowed: () => true };

export type RobotsFetcher = (
  robotsUrl: string,
  signal?: AbortSignal,
) => Promise<{ status: number; text: string } | null>;

async function defaultFetchRobots(
  robotsUrl: string,
  signal?: AbortSignal,
): Promise<{ status: number; text: string } | null> {
  try {
    const response = await guardedHttpFetch(robotsUrl, {
      headers: { "User-Agent": PRODUCT_USER_AGENT, Accept: "text/plain,*/*;q=0.1" },
      signal: combineTimeoutSignal(ROBOTS_TIMEOUT_MS, signal),
    });
    if (response.status >= 300 || !response.ok) {
      await response.body?.cancel().catch(() => {
        /* ignore body cancel errors on non-200 robots response */
      });
      return { status: response.status, text: "" };
    }
    const text = (await response.text()).slice(0, MAX_ROBOTS_BYTES);
    return { status: response.status, text };
  } catch {
    return null;
  }
}

/** Per-origin cached RFC 9309 robots.txt checker. */
export class RobotsChecker {
  private readonly cache: LRUCache<string, RobotsRuleset>;
  private readonly fetchRobots: RobotsFetcher;
  private readonly userAgents: readonly string[];

  constructor(
    options: {
      fetchRobots?: RobotsFetcher;
      userAgents?: readonly string[];
      maxOrigins?: number;
      ttlMs?: number;
    } = {},
  ) {
    this.fetchRobots = options.fetchRobots ?? defaultFetchRobots;
    this.userAgents = options.userAgents ?? ["SearchMemoryMCP"];
    this.cache = new LRUCache<string, RobotsRuleset>({
      max: options.maxOrigins ?? 500,
      ttl: options.ttlMs ?? DEFAULT_CACHE_TTL_MS,
    });
  }

  async isAllowed(url: string, signal?: AbortSignal): Promise<boolean> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }

    const origin = parsed.origin;
    let rules = this.cache.get(origin);
    if (!rules) {
      const fetched = await this.fetchRobots(`${origin}/robots.txt`, signal);
      if (!fetched || fetched.status >= 400) {
        // Per RFC 9309 §2.3.1.3-4, unreachable or 4xx robots.txt permits crawling.
        rules = ALLOW_ALL;
      } else {
        rules = parseRobotsTxt(fetched.text, this.userAgents);
      }
      this.cache.set(origin, rules);
    }

    return rules.isAllowed(`${parsed.pathname}${parsed.search}`);
  }
}
