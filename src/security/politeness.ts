import { LRUCache } from "lru-cache";

const MAX_RETRY_AFTER_MS = 30 * 60 * 1000; // 30 minutes cap

/**
 * Parses an HTTP `Retry-After` header (RFC 9110 §10.2.3) in either
 * delta-seconds or HTTP-date format, returning a bounded delay in ms or null.
 */
export function parseRetryAfterMs(header: string | null | undefined, nowMs = Date.now()): number | null {
  const trimmed = header?.trim();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return Math.min(MAX_RETRY_AFTER_MS, seconds * 1000);
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isNaN(parsedDate)) return null;
  const delta = Math.max(0, parsedDate - nowMs);
  return Math.min(MAX_RETRY_AFTER_MS, delta);
}

/** Error raised by a search provider when an upstream returns 429/503 with Retry-After. */
export class ProviderRateLimitError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs: number,
  ) {
    super(message);
    this.name = "ProviderRateLimitError";
  }
}

/**
 * Shared per-host cooldown table so a 429/Retry-After from HTTP prevents
 * immediate retries via Playwright or a third-party reader against the same host.
 */
export class HostCooldownTracker {
  private readonly now: () => number;
  private readonly cooldowns: LRUCache<string, number>;

  constructor(options: { now?: () => number; maxHosts?: number } = {}) {
    this.now = options.now ?? (() => performance.now());
    this.cooldowns = new LRUCache<string, number>({ max: options.maxHosts ?? 1_000 });
  }

  setCooldown(hostname: string, durationMs: number): void {
    const key = hostname.trim().toLowerCase();
    if (!key || durationMs <= 0) return;
    const bounded = Math.min(MAX_RETRY_AFTER_MS, Math.round(durationMs));
    const nextUntil = this.now() + bounded;
    const existing = this.cooldowns.get(key) ?? 0;
    if (nextUntil > existing) {
      this.cooldowns.set(key, nextUntil);
    }
  }

  isCoolingDown(hostname: string): boolean {
    const key = hostname.trim().toLowerCase();
    const until = this.cooldowns.get(key);
    if (until === undefined) return false;
    if (until <= this.now()) {
      this.cooldowns.delete(key);
      return false;
    }
    return true;
  }
}
