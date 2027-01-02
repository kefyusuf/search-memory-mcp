import { AsyncLocalStorage } from "node:async_hooks";

export const PROVIDER_PHASE_FIELDS = [
  "urlValidationMs",
  "dns4Ms",
  "dns6Ms",
  "socketLookupMs",
  "connectAndHeadersMs",
  "bodyMs",
  "parseMs",
  "waitMs",
] as const;
export type ProviderPhase = (typeof PROVIDER_PHASE_FIELDS)[number];
export type ProviderTimings = {
  transportAttempts: number;
  emptyRetries?: number;
  validationTimeouts?: number;
  validationReuseHits?: number;
  extendedValidationReuseHits?: number;
  fallbackDnsStarts?: number;
  fallbackDnsUses?: number;
  ddgDnsDeferrals?: number;
  recoveryTripsAvoided?: number;
} & Partial<Record<ProviderPhase, number>>;
const scope = new AsyncLocalStorage<ProviderTimings>();
export type ProviderPhaseObservation = {
  provider: string;
  status: string;
  durationMs: number;
  resultCount: number;
  cachedEmpty?: boolean;
  requestedWaitMs?: number;
  resumed?: boolean;
  phaseTimings?: ProviderTimings;
};
const observer = new AsyncLocalStorage<(observation: ProviderPhaseObservation) => void>();
export function withProviderPhaseObserver<T>(
  listener: (observation: ProviderPhaseObservation) => void,
  operation: () => T,
): T {
  return observer.run(listener, operation);
}
export function publishProviderPhaseObservation(observation: ProviderPhaseObservation): void {
  const listener = observer.getStore();
  if (!listener) return;
  listener({
    provider: ["duckduckgo", "marginalia", "bing"].includes(observation.provider) ? observation.provider : "other",
    status: ["ok", "empty", "error", "backoff", "deferred"].includes(observation.status)
      ? observation.status
      : "unknown",
    durationMs: observation.durationMs,
    resultCount: observation.resultCount,
    ...(observation.cachedEmpty ? { cachedEmpty: true } : {}),
    ...(observation.resumed ? { resumed: true } : {}),
    ...(typeof observation.requestedWaitMs === "number" &&
    Number.isFinite(observation.requestedWaitMs) &&
    observation.requestedWaitMs >= 0
      ? { requestedWaitMs: observation.requestedWaitMs }
      : {}),
    ...(observation.phaseTimings ? { phaseTimings: snapshotProviderTimings(observation.phaseTimings) } : {}),
  });
}
const allowed = new Set<string>(PROVIDER_PHASE_FIELDS);

export const createProviderTimings = (): ProviderTimings => ({ transportAttempts: 0 });
export function withProviderTimings<T>(timings: ProviderTimings, operation: () => T): T {
  return scope.run(timings, operation);
}
export function recordProviderTransport(): void {
  const timing = scope.getStore();
  if (timing) timing.transportAttempts++;
}
/** Retry starts are separate from transport hops, which can fail admission or redirect. */
export function recordProviderEmptyRetry(): void {
  const timing = scope.getStore();
  if (timing) timing.emptyRetries = (timing.emptyRetries ?? 0) + 1;
}
/** Count only actual prevalidation timer expiry, never a caller or total-budget abort. */
export function recordProviderValidationTimeout(): void {
  const timing = scope.getStore();
  if (timing) timing.validationTimeouts = (timing.validationTimeouts ?? 0) + 1;
}
export function recordProviderValidationReuse(extended: boolean): void {
  const timing = scope.getStore();
  if (!timing) return;
  timing.validationReuseHits = (timing.validationReuseHits ?? 0) + 1;
  if (extended) timing.extendedValidationReuseHits = (timing.extendedValidationReuseHits ?? 0) + 1;
}
export function recordFallbackEvent(event: "fallbackDnsStarts" | "fallbackDnsUses" | "ddgDnsDeferrals"): void {
  const timing = scope.getStore();
  if (timing) timing[event] = (timing[event] ?? 0) + 1;
}
export function recordProviderRecoveryTripAvoided(): void {
  const timing = scope.getStore();
  if (timing) timing.recoveryTripsAvoided = (timing.recoveryTripsAvoided ?? 0) + 1;
}
export function beginProviderPhase(phase: ProviderPhase): () => void {
  const timing = scope.getStore();
  if (!timing || !allowed.has(phase))
    return () => {
      /* No scoped measurement to complete. */
    };
  const start = performance.now();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    timing[phase] = (timing[phase] ?? 0) + Math.max(0, performance.now() - start);
  };
}
export async function measureProviderPhase<T>(phase: ProviderPhase, operation: () => Promise<T>): Promise<T> {
  const finish = beginProviderPhase(phase);
  try {
    return await operation();
  } finally {
    finish();
  }
}
export function measureProviderPhaseSync<T>(phase: ProviderPhase, operation: () => T): T {
  const finish = beginProviderPhase(phase);
  try {
    return operation();
  } finally {
    finish();
  }
}
export function snapshotProviderTimings(timing: ProviderTimings): ProviderTimings {
  const snapshot: ProviderTimings = { transportAttempts: timing.transportAttempts };
  for (const key of [
    "emptyRetries",
    "validationTimeouts",
    "validationReuseHits",
    "extendedValidationReuseHits",
    "fallbackDnsStarts",
    "fallbackDnsUses",
    "ddgDnsDeferrals",
    "recoveryTripsAvoided",
  ] as const) {
    const value = timing[key];
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) snapshot[key] = value;
  }
  for (const key of PROVIDER_PHASE_FIELDS) {
    const value = timing[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) snapshot[key] = Math.round(value);
  }
  return snapshot;
}
