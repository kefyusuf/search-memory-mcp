import { logEvent } from "./observability/logger.js";

export interface TokenBucketConfig {
  maxTokens: number;
  refillRatePerSecond: number;
}

export class TokenBucket {
  private tokens: number;
  private lastRefill: number;
  private readonly config: TokenBucketConfig;

  constructor(config: TokenBucketConfig) {
    this.config = config;
    this.tokens = config.maxTokens;
    this.lastRefill = performance.now();
  }

  private refill(): void {
    const now = performance.now();
    const elapsed = Math.max(0, (now - this.lastRefill) / 1000);
    const toAdd = elapsed * this.config.refillRatePerSecond;
    this.tokens = Math.min(this.config.maxTokens, this.tokens + toAdd);
    this.lastRefill = now;
  }

  tryConsume(count: number = 1): { allowed: boolean; retryAfterMs: number } {
    this.refill();
    if (this.tokens >= count) {
      this.tokens -= count;
      return { allowed: true, retryAfterMs: 0 };
    }
    const tokensNeeded = count - this.tokens;
    const retryAfterMs = Math.ceil((tokensNeeded / this.config.refillRatePerSecond) * 1000);
    return { allowed: false, retryAfterMs };
  }

  getStats(): { available: number; max: number } {
    this.refill();
    return { available: Math.floor(this.tokens), max: this.config.maxTokens };
  }
}

function parseRateLimit(raw: string | undefined, defaultValue: number, label: string): TokenBucket {
  const trimmed = raw?.trim();
  const perMinute = trimmed ? Number(trimmed) : defaultValue;
  if (!Number.isSafeInteger(perMinute) || perMinute <= 0) {
    logEvent("warn", "invalid_rate_limit_env", { label, fallbackPerMinute: defaultValue });
    return new TokenBucket({
      maxTokens: defaultValue,
      refillRatePerSecond: defaultValue / 60,
    });
  }
  return new TokenBucket({
    maxTokens: perMinute,
    refillRatePerSecond: perMinute / 60,
  });
}

export function createSearchRateLimiter(): TokenBucket {
  return parseRateLimit(process.env.RATE_LIMIT_SEARCH_PER_MIN, 10, "RATE_LIMIT_SEARCH_PER_MIN");
}

export function createFetchRateLimiter(): TokenBucket {
  return parseRateLimit(process.env.RATE_LIMIT_FETCH_PER_MIN, 20, "RATE_LIMIT_FETCH_PER_MIN");
}
