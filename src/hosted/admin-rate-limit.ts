/**
 * Sliding-window throttle for the operator admin surface (ADR-0006).
 * Checked before token authentication so repeated guesses cannot hammer the
 * timing-safe compare. Keys are socket peer addresses; proxy headers are never
 * trusted. Process-local by design with bounded peer cardinality.
 */
export type AdminRateLimit = Readonly<{ limit: number; windowMs: number; maxPeers?: number }>;

const DEFAULT_MAX_PEERS = 4_096;

export class AdminRateLimiter {
  private readonly history = new Map<string, number[]>();
  private readonly maxPeers: number;
  private lastSweepAt = 0;

  constructor(private readonly limit: AdminRateLimit) {
    const maxPeers = limit?.maxPeers ?? DEFAULT_MAX_PEERS;
    if (
      !limit ||
      !Number.isSafeInteger(limit.limit) ||
      limit.limit <= 0 ||
      !Number.isSafeInteger(limit.windowMs) ||
      limit.windowMs <= 0 ||
      !Number.isSafeInteger(maxPeers) ||
      maxPeers <= 0
    ) {
      throw new Error("invalid_admin_rate_limit");
    }
    this.maxPeers = maxPeers;
  }

  get size(): number {
    return this.history.size;
  }

  private sweepExpired(cutoff: number): void {
    for (const [peer, timestamps] of this.history) {
      const retained = timestamps.filter((timestamp) => timestamp > cutoff);
      if (retained.length === 0) this.history.delete(peer);
      else this.history.set(peer, retained);
    }
  }

  /**
   * True when this peer may proceed; only allowed calls record a timestamp
   * (denied calls do not extend the block window).
   */
  check(key: string): boolean {
    const now = performance.now(); // Monotonic time avoids wall-clock adjustment resetting quotas.
    const cutoff = now - this.limit.windowMs;

    // Avoid O(N*M) full-map sweeps on every call; sweep periodically or when at capacity.
    if (
      now - this.lastSweepAt >= this.limit.windowMs ||
      (!this.history.has(key) && this.history.size >= this.maxPeers)
    ) {
      this.sweepExpired(cutoff);
      this.lastSweepAt = now;
    }

    const existing = this.history.get(key);
    const retained = existing ? existing.filter((timestamp) => timestamp > cutoff) : [];
    if (retained.length >= this.limit.limit) {
      // Refresh LRU order for active blocked peers without recording the denied call.
      this.history.delete(key);
      this.history.set(key, retained);
      return false;
    }

    retained.push(now);
    this.history.delete(key);
    this.history.set(key, retained);

    while (this.history.size > this.maxPeers) {
      const oldestKey = this.history.keys().next().value;
      if (oldestKey === undefined) break;
      this.history.delete(oldestKey);
    }
    return true;
  }
}
