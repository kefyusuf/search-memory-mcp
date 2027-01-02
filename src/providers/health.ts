import { recordProviderRecoveryTripAvoided } from "../runtime/provider-timing.js";

export type CircuitState = "closed" | "open" | "half-open";

export type ProviderHealthSnapshot = {
  state: CircuitState;
  available: boolean;
  recentAttempts: number;
  recentSuccesses: number;
  recentFailures: number;
  successRate: number | null;
  backoffRemainingMs: number;
};

export type ProviderHealthTrackerOptions = {
  /** Monotonic clock in milliseconds (defaults to performance.now()). */
  now?: () => number;
  /** Random source in [0, 1) for half-open probe backoff jitter (defaults to Math.random). */
  random?: () => number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  jitterRatio?: number;
};

export class ProviderHealthTracker {
  history = new Map<string, boolean[]>();
  backoffUntil = new Map<string, number>();

  private readonly states = new Map<string, CircuitState>();
  private readonly probeInFlight = new Set<string>();
  private readonly challengeCooldowns = new Map<
    string,
    { nextTrialAt: number; inFlight: boolean; lastWaitAt?: number; paceUntil?: number }
  >();
  private readonly recoveryTrialAt = new Map<string, number>();
  private readonly backoffLevels = new Map<string, number>();
  private readonly lastSuccessAt = new Map<string, number>();
  private pairedTimeoutUntil = 0;

  private readonly now: () => number;
  private readonly random: () => number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly jitterRatio: number;

  private static readonly WINDOW = 5;
  private static readonly RECENT_SUCCESS_MS = 120_000;
  private static readonly CHALLENGE_GRACE_MS = 5_000;
  private static readonly CHALLENGE_TRIAL_INTERVAL_MS = 10_000;
  private static readonly HANDOFF_WINDOW_MS = 30_000;
  private static readonly THRESHOLD = 0.4;
  private static readonly BACKOFF_MS = 2 * 60 * 1000;
  private static readonly MAX_BACKOFF_MS = 30 * 60 * 1000;
  private static readonly JITTER_RATIO = 0.2;

  constructor(options?: ProviderHealthTrackerOptions) {
    this.now = options?.now ?? (() => performance.now());
    this.random = options?.random ?? Math.random;
    this.baseBackoffMs = options?.baseBackoffMs ?? ProviderHealthTracker.BACKOFF_MS;
    this.maxBackoffMs = options?.maxBackoffMs ?? ProviderHealthTracker.MAX_BACKOFF_MS;
    this.jitterRatio = options?.jitterRatio ?? ProviderHealthTracker.JITTER_RATIO;
  }

  private advanceIfExpired(name: string): void {
    const state = this.states.get(name) ?? "closed";
    if (state !== "open") return;

    const until = this.backoffUntil.get(name);
    if (until === undefined || until <= this.now()) {
      this.backoffUntil.delete(name);
      // Keep the origin of the pending probe. Half-open is never a live cooldown.
      this.states.set(name, "half-open");
      this.probeInFlight.delete(name);
    }
  }

  private computeProbeBackoffMs(level: number): number {
    const exponential = Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** level);
    const jitterFactor = 1 + (this.random() * 2 - 1) * this.jitterRatio;
    return Math.max(1, Math.min(this.maxBackoffMs, Math.round(exponential * jitterFactor)));
  }

  /** One short-lived routing hint after both peer validations fail in the same search.
   * Never opens a circuit or bypasses a provider's existing backoff. */
  recordPairedValidationTimeout(): void {
    this.pairedTimeoutUntil = this.now() + 10_000;
  }

  takePairedValidationTimeout(): boolean {
    if (this.now() >= this.pairedTimeoutUntil) return false;
    this.pairedTimeoutUntil = 0;
    return true;
  }

  /** A live non-empty response is useful evidence only until a miss or expiry. */
  hasRecentSuccess(name: string): boolean {
    const observedAt = this.lastSuccessAt.get(name);
    if (observedAt === undefined) return false;
    const age = this.now() - observedAt;
    return age >= 0 && age < ProviderHealthTracker.RECENT_SUCCESS_MS;
  }

  recordMiss(name: string): void {
    // Empty pages and short local cutoffs weaken confidence without counting as outages.
    this.lastSuccessAt.delete(name);
    this.releaseProbe(name);
  }

  record(name: string, success: boolean): void {
    this.advanceIfExpired(name);
    const state = this.states.get(name) ?? "closed";
    if (success && state !== "open") {
      if (name === "duckduckgo" || name === "marginalia") this.pairedTimeoutUntil = 0;
      this.lastSuccessAt.set(name, this.now());
      this.recoveryTrialAt.delete(name);
    } else this.lastSuccessAt.delete(name);

    if (state === "half-open") {
      this.probeInFlight.delete(name);
      this.challengeCooldowns.delete(name);
      if (success) {
        // Recovery probe succeeded: close circuit and clear stale failure history
        // so the first post-recovery success never re-triggers backoff.
        this.states.set(name, "closed");
        this.backoffLevels.delete(name);
        this.backoffUntil.delete(name);
        this.history.set(name, [true]);
        return;
      }

      // Recovery probe failed: reopen with exponential backoff + jitter.
      const nextLevel = (this.backoffLevels.get(name) ?? 0) + 1;
      this.backoffLevels.set(name, nextLevel);
      this.states.set(name, "open");
      this.backoffUntil.set(name, this.now() + this.computeProbeBackoffMs(nextLevel));

      const attempts = this.history.get(name) ?? [];
      attempts.push(false);
      if (attempts.length > ProviderHealthTracker.WINDOW) {
        attempts.splice(0, attempts.length - ProviderHealthTracker.WINDOW);
      }
      this.history.set(name, attempts);
      return;
    }

    const attempts = this.history.get(name) ?? [];
    attempts.push(success);

    if (attempts.length > ProviderHealthTracker.WINDOW) {
      attempts.splice(0, attempts.length - ProviderHealthTracker.WINDOW);
    }

    this.history.set(name, attempts);

    // A fresh success proves reachability; stale failures alone must not open a
    // closed circuit immediately after recovery. Keep history for the next failure.
    if (attempts.length === ProviderHealthTracker.WINDOW) {
      const successCount = attempts.filter(Boolean).length;
      const successRate = successCount / ProviderHealthTracker.WINDOW;
      if (success && state === "closed" && successRate <= ProviderHealthTracker.THRESHOLD)
        recordProviderRecoveryTripAvoided();
      if (!success && successRate <= ProviderHealthTracker.THRESHOLD) {
        this.challengeCooldowns.delete(name);
        this.states.set(name, "open");
        this.backoffLevels.set(name, 0);
        this.probeInFlight.delete(name);
        this.backoffUntil.set(name, Math.max(this.backoffUntil.get(name) ?? 0, this.now() + this.baseBackoffMs));
      }
    }
  }

  /** Confirmed verification blocks immediately use the existing base cooldown and probe lifecycle. */
  recordChallenge(name: string): void {
    this.lastSuccessAt.delete(name);
    this.advanceIfExpired(name);
    const state = this.states.get(name) ?? "closed";
    const cooldown = (state === "open" ? this.challengeCooldowns.get(name) : undefined) ?? {
      nextTrialAt: this.now() + ProviderHealthTracker.CHALLENGE_GRACE_MS,
      inFlight: false,
    };
    if (state === "half-open") {
      this.record(name, false);
      this.challengeCooldowns.set(name, cooldown);
      return;
    }
    const attempts = this.history.get(name) ?? [];
    attempts.push(false);
    if (attempts.length > ProviderHealthTracker.WINDOW)
      attempts.splice(0, attempts.length - ProviderHealthTracker.WINDOW);
    this.history.set(name, attempts);
    // Already dispatched concurrent responses do not keep extending the cooldown.
    this.challengeCooldowns.set(name, cooldown);
    if (state === "open") return;
    this.probeInFlight.delete(name);
    this.backoffLevels.set(name, 0);
    this.states.set(name, "open");
    this.backoffUntil.set(name, this.now() + this.baseBackoffMs);
  }

  /**
   * Immediately opens the circuit for at least `retryAfterMs` when a provider
   * returns HTTP 429/503 with a server-specified Retry-After delay (RFC 9110 §10.2.3).
   */
  recordRateLimit(name: string, retryAfterMs: number): void {
    this.lastSuccessAt.delete(name);
    this.challengeCooldowns.delete(name);
    this.probeInFlight.delete(name);
    const delay = Math.max(1_000, Math.min(this.maxBackoffMs, Math.round(retryAfterMs)));
    this.states.set(name, "open");
    // A shorter response from an overlapping request cannot revoke a longer Retry-After.
    this.backoffUntil.set(name, Math.max(this.backoffUntil.get(name) ?? 0, this.now() + delay));
    const attempts = this.history.get(name) ?? [];
    attempts.push(false);
    if (attempts.length > ProviderHealthTracker.WINDOW) {
      attempts.splice(0, attempts.length - ProviderHealthTracker.WINDOW);
    }
    this.history.set(name, attempts);
  }

  /** Read-only routing provenance; never acquires a probe or extends a cooldown. */
  isChallengeCoolingDown(name: string): boolean {
    this.advanceIfExpired(name);
    return this.states.get(name) === "open" && this.challengeCooldowns.has(name);
  }

  /** Bind late failures, including deferred waits, to the opportunity that admitted them. */
  trialFailureHandler(blocked: string, peer: string): () => void {
    const cooldown = this.challengeCooldowns.get(blocked);
    const nextTrialAt = cooldown?.nextTrialAt;
    return () => {
      if (this.states.get(peer) === "open") {
        this.recoveryTrialAt.set(peer, this.now() + ProviderHealthTracker.CHALLENGE_TRIAL_INTERVAL_MS);
      } else if (cooldown && cooldown.nextTrialAt === nextTrialAt) {
        // Skip one interval on a transient failure. Ordinary fallback stays available.
        cooldown.nextTrialAt += ProviderHealthTracker.CHALLENGE_TRIAL_INTERVAL_MS;
      }
    };
  }

  /** A confirmed challenge can supply a short recovery when another probe is due.
   * Acquiring a trial installs a fresh spacing deadline even on a neutral release. */
  isChallengeProbeDue(name: string): boolean {
    const cooldown = this.challengeCooldowns.get(name);
    if (!cooldown) return false;
    const due = this.recoveryTrialAt.get(name) ?? cooldown.nextTrialAt;
    return this.now() >= due && this.isAvailable(name) && this.states.get(name) === "half-open";
  }

  isTrialRecoveryDue(name: string): boolean {
    const due = this.recoveryTrialAt.get(name);
    return due !== undefined && this.now() >= due && this.isAvailable(name) && this.states.get(name) === "half-open";
  }

  /** Pace only repeated short handoffs that ended at Bing while a DDG probe is pending. */
  recordWaitOutcome(name: string, outcome: "unused" | "hit"): void {
    const cooldown = this.challengeCooldowns.get(name);
    if (!cooldown || this.states.get(name) !== "half-open" || this.isPacingWaits(name)) return;
    if (outcome === "hit") {
      delete cooldown.lastWaitAt;
      return;
    }
    const now = this.now();
    if (cooldown.lastWaitAt !== undefined && now - cooldown.lastWaitAt < ProviderHealthTracker.HANDOFF_WINDOW_MS) {
      cooldown.paceUntil = now + ProviderHealthTracker.HANDOFF_WINDOW_MS;
      cooldown.nextTrialAt = now + ProviderHealthTracker.CHALLENGE_TRIAL_INTERVAL_MS;
    }
    cooldown.lastWaitAt = now;
  }

  isPacingWaits(name: string): boolean {
    const until = this.challengeCooldowns.get(name)?.paceUntil;
    return until !== undefined && this.states.get(name) === "half-open" && this.now() < until;
  }

  /** Space peer trials within the current challenge without acquiring a probe on the blocked provider. */
  tryAcquireChallengeTrial(name: string): (() => void) | undefined {
    if (!this.isChallengeCoolingDown(name) && !this.isPacingWaits(name)) return;
    const cooldown = this.challengeCooldowns.get(name);
    const now = this.now();
    if (!cooldown || cooldown.inFlight || now < cooldown.nextTrialAt) return;
    cooldown.inFlight = true;
    cooldown.nextTrialAt = now + ProviderHealthTracker.CHALLENGE_TRIAL_INTERVAL_MS;
    // A late completion may release only the cooldown it started in.
    return () => {
      cooldown.inFlight = false;
    };
  }

  isAvailable(name: string): boolean {
    this.advanceIfExpired(name);
    const state = this.states.get(name) ?? "closed";
    if (state === "open") return false;
    if (state === "half-open") return !this.probeInFlight.has(name);
    return true;
  }

  /**
   * Acquires permission to execute a request against the provider.
   * In half-open state, only a single concurrent probe is permitted.
   */
  tryAcquire(name: string, priorityTrial = false): boolean {
    this.advanceIfExpired(name);
    const state = this.states.get(name) ?? "closed";
    if (state === "open") return false;
    if (state === "half-open") {
      if (this.probeInFlight.has(name)) return false;
      this.probeInFlight.add(name);
      // A neutral release (e.g. caller cancellation) must not cause a tight retry loop.
      if (priorityTrial) this.recoveryTrialAt.set(name, this.now() + ProviderHealthTracker.CHALLENGE_TRIAL_INTERVAL_MS);
      return true;
    }
    return true;
  }

  /**
   * Releases an in-flight half-open probe slot without recording a failure
   * (for example, when a provider returns a valid HTTP 200 with 0 results).
   */
  releaseProbe(name: string): void {
    this.probeInFlight.delete(name);
  }

  getSnapshot(name: string): ProviderHealthSnapshot {
    const available = this.isAvailable(name);
    const state = this.states.get(name) ?? "closed";
    const attempts = this.history.get(name) ?? [];
    const recentSuccesses = attempts.filter(Boolean).length;
    const backoffUntil = this.backoffUntil.get(name);
    const backoffRemainingMs = backoffUntil === undefined ? 0 : Math.max(0, Math.round(backoffUntil - this.now()));

    return {
      state,
      available,
      recentAttempts: attempts.length,
      recentSuccesses,
      recentFailures: attempts.length - recentSuccesses,
      successRate: attempts.length > 0 ? recentSuccesses / attempts.length : null,
      backoffRemainingMs,
    };
  }
}
