import { afterEach, expect, it, vi } from "vitest";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { WEB_SEARCH_OUTPUT_SCHEMA } from "../tools/output-schemas.js";
import {
  createProviderTimings,
  withProviderTimings,
  measureProviderPhase,
  measureProviderPhaseSync,
  snapshotProviderTimings,
  beginProviderPhase,
  withProviderPhaseObserver,
  publishProviderPhaseObservation,
  recordProviderEmptyRetry,
  recordProviderValidationTimeout,
  recordProviderValidationReuse,
  recordProviderRecoveryTripAvoided,
} from "../runtime/provider-timing.js";

it("isolates reuse/recovery counters and rejects unsafe or malformed values", () => {
  const a = createProviderTimings(),
    b = createProviderTimings();
  withProviderTimings(a, () => {
    recordProviderValidationReuse(true);
    recordProviderRecoveryTripAvoided();
  });
  withProviderTimings(b, () => recordProviderValidationReuse(false));
  expect(snapshotProviderTimings(a)).toEqual({
    transportAttempts: 0,
    validationReuseHits: 1,
    extendedValidationReuseHits: 1,
    recoveryTripsAvoided: 1,
  });
  expect(snapshotProviderTimings(b)).toEqual({ transportAttempts: 0, validationReuseHits: 1 });
  for (const key of [
    "validationReuseHits",
    "extendedValidationReuseHits",
    "fallbackDnsStarts",
    "fallbackDnsUses",
    "ddgDnsDeferrals",
    "recoveryTripsAvoided",
  ])
    for (const value of [-1, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])
      expect(snapshotProviderTimings({ transportAttempts: 1, [key]: value })).toEqual({ transportAttempts: 1 });
});

it.each([
  "validationTimeouts",
  "validationReuseHits",
  "extendedValidationReuseHits",
  "fallbackDnsStarts",
  "fallbackDnsUses",
  "ddgDnsDeferrals",
  "recoveryTripsAvoided",
])("accepts %s in the SDK schema and rejects malformed/private fields", (counter) => {
  const validate = new AjvJsonSchemaValidator().getValidator(WEB_SEARCH_OUTPUT_SCHEMA);
  const payload = (phaseTimings: Record<string, unknown>) => ({
    query: "fixture",
    providerAttempts: [{ provider: "marginalia", status: "error", resultCount: 0, durationMs: 1000, phaseTimings }],
  });
  expect(validate(payload({ transportAttempts: 1, [counter]: 1 })).valid).toBe(true);
  expect(validate(payload({ transportAttempts: 1, [counter]: 0.5 })).valid).toBe(false);
  expect(validate(payload({ transportAttempts: 1, [counter]: 1, privateUrl: "secret" })).valid).toBe(false);
});

it("keeps validation timeout counters scoped, integer-only and privacy allowlisted", () => {
  const a = createProviderTimings(),
    b = createProviderTimings();
  withProviderTimings(a, () => {
    recordProviderValidationTimeout();
    recordProviderValidationTimeout();
  });
  expect(snapshotProviderTimings(a)).toEqual({ transportAttempts: 0, validationTimeouts: 2 });
  expect(snapshotProviderTimings(b)).toEqual({ transportAttempts: 0 });
  for (const value of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])
    expect(snapshotProviderTimings({ transportAttempts: 1, validationTimeouts: value })).toEqual({
      transportAttempts: 1,
    });
});

it("keeps retry counters local and drops malformed or unallowlisted state", () => {
  const a = createProviderTimings(),
    b = createProviderTimings();
  withProviderTimings(a, () => recordProviderEmptyRetry());
  expect(snapshotProviderTimings(a)).toEqual({ transportAttempts: 0, emptyRetries: 1 });
  expect(snapshotProviderTimings(b)).toEqual({ transportAttempts: 0 });
  for (const value of [-1, 0.5, Number.NaN])
    expect(snapshotProviderTimings({ transportAttempts: 1, emptyRetries: value })).toEqual({ transportAttempts: 1 });
});

afterEach(() => vi.useRealTimers());
it("keeps concurrent request scopes separate and captures failed phase durations", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const a = createProviderTimings(),
    b = createProviderTimings();
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const first = withProviderTimings(a, () => measureProviderPhase("bodyMs", () => wait(10)));
  const second = withProviderTimings(b, () =>
    measureProviderPhase("urlValidationMs", async () => {
      await wait(5);
      throw new Error("synthetic");
    }),
  ).catch(() => {});
  await vi.advanceTimersByTimeAsync(10);
  await Promise.all([first, second]);
  expect(snapshotProviderTimings(a)).toEqual({ transportAttempts: 0, bodyMs: 10 });
  expect(snapshotProviderTimings(b)).toEqual({ transportAttempts: 0, urlValidationMs: 5 });
});
it("records synchronous parsing failures and exports only finite allowlisted numeric fields", () => {
  const timing = createProviderTimings();
  expect(() =>
    withProviderTimings(timing, () =>
      measureProviderPhaseSync("parseMs", () => {
        throw new Error("synthetic");
      }),
    ),
  ).toThrow();
  Object.assign(timing, { privateQuery: "sensitive", bodyMs: Number.NaN });
  const snapshot = snapshotProviderTimings(timing);
  expect(snapshot.parseMs).toBeGreaterThanOrEqual(0);
  expect(snapshot).not.toHaveProperty("privateQuery");
  expect(snapshot).not.toHaveProperty("bodyMs");
});

it("does not mutate a published snapshot when an asynchronous phase completes late", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const timing = createProviderTimings();
  const finish = withProviderTimings(timing, () => beginProviderPhase("dns6Ms"));
  const snapshot = snapshotProviderTimings(timing);
  await vi.advanceTimersByTimeAsync(5);
  finish();
  expect(snapshot).toEqual({ transportAttempts: 0 });
  expect(snapshotProviderTimings(timing).dns6Ms).toBe(5);
});

it("exports failed attempts only to an explicit observer and drops arbitrary payload fields", () => {
  const rows: unknown[] = [];
  const attempt = {
    provider: "bing",
    status: "error",
    durationMs: 10,
    resultCount: 0,
    error: "private-url",
    query: "private-query",
    phaseTimings: { transportAttempts: 1, bodyMs: 8 },
  };
  publishProviderPhaseObservation(attempt);
  expect(rows).toHaveLength(0);
  withProviderPhaseObserver(
    (row) => rows.push(row),
    () => publishProviderPhaseObservation(attempt),
  );
  expect(rows).toEqual([
    {
      provider: "bing",
      status: "error",
      durationMs: 10,
      resultCount: 0,
      phaseTimings: { transportAttempts: 1, bodyMs: 8 },
    },
  ]);
  expect(JSON.stringify(rows)).not.toContain("private");
});
