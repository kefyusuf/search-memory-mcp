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
export type ProviderTimings = { transportAttempts: number } & Partial<Record<ProviderPhase, number>>;
const scope = new AsyncLocalStorage<ProviderTimings>();
const allowed = new Set<string>(PROVIDER_PHASE_FIELDS);

export const createProviderTimings = (): ProviderTimings => ({ transportAttempts: 0 });
export function withProviderTimings<T>(timings: ProviderTimings, operation: () => T): T {
  return scope.run(timings, operation);
}
export function recordProviderTransport(): void {
  const timing = scope.getStore();
  if (timing) timing.transportAttempts++;
}
export function beginProviderPhase(phase: ProviderPhase): () => void {
  const timing = scope.getStore();
  if (!timing || !allowed.has(phase)) return () => {};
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
  for (const key of PROVIDER_PHASE_FIELDS) {
    const value = timing[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) snapshot[key] = Math.round(value);
  }
  return snapshot;
}
