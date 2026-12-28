import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { promises as dns, type lookup as systemLookup, type LookupAddress } from "node:dns";
import {
  createGuardedHttpFetcher,
  closeGuardedHttpAgents,
  isGuardedFetchRejection,
} from "../security/guarded-fetch.js";
import { fetchSearchHtml } from "../providers/shared.js";
import { searchMarginalia } from "../providers/marginalia.js";
import { readFileSync } from "node:fs";
import { createProviderTimings, withProviderTimings, snapshotProviderTimings } from "../runtime/provider-timing.js";

const transport = vi.hoisted(() => vi.fn());
vi.mock("undici", async (original) => ({ ...(await original<typeof import("undici")>()), fetch: transport }));
const reuse = { reuseValidation: true };

it("gives Bing thirty non-sliding seconds while a shorter-horizon caller still expires at ten", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  const url = "https://bing-horizon.example/search";
  await fetchSearchHtml("bing", url, { acceptLanguage: "en" });
  await vi.advanceTimersByTimeAsync(15000);
  const timing = createProviderTimings();
  await withProviderTimings(timing, () => fetchSearchHtml("bing", url, { acceptLanguage: "en" }));
  expect(snapshotProviderTimings(timing)).toMatchObject({ validationReuseHits: 1, extendedValidationReuseHits: 1 });
  expect(dns.resolve4).toHaveBeenCalledTimes(1);
  await fetchSearchHtml("marginalia", url, { acceptLanguage: "en" });
  expect(dns.resolve4).toHaveBeenCalledTimes(2);
  // The shorter caller's successful recheck is the new positive observation.
  await vi.advanceTimersByTimeAsync(29000);
  await fetchSearchHtml("bing", url, { acceptLanguage: "en" });
  expect(dns.resolve4).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1000);
  await fetchSearchHtml("bing", url, { acceptLanguage: "en" });
  expect(dns.resolve4).toHaveBeenCalledTimes(3);
});

it.each([9999, 10000, 29999, 30000])(
  "counts reuse and its extended interval at age %i without moving the horizon",
  async (age) => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const fetch = createGuardedHttpFetcher();
    const options = { reuseValidation: true, validationReuseMs: 30000 };
    await fetch("https://observed-horizon.example/a", {}, options);
    await vi.advanceTimersByTimeAsync(age);
    const timing = createProviderTimings();
    await withProviderTimings(timing, () => fetch("https://observed-horizon.example/b", {}, options));
    const snapshot = snapshotProviderTimings(timing);
    expect(snapshot).toEqual({
      transportAttempts: 0,
      ...(age < 30000 ? { validationReuseHits: 1 } : {}),
      ...(age >= 10000 && age < 30000 ? { extendedValidationReuseHits: 1 } : {}),
      ...(age === 30000 ? { dns4Ms: 0, dns6Ms: 0 } : {}),
      urlValidationMs: 0,
      connectAndHeadersMs: 0,
    });
  },
);

it("caps extended authorization at thirty seconds without sliding hits or enabling content reuse", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  const fetch = createGuardedHttpFetcher();
  const extended = { reuseValidation: true, validationReuseMs: 60000 };
  await fetch("https://bounded-horizon.example/a", {}, extended);
  await vi.advanceTimersByTimeAsync(29000);
  await fetch("https://bounded-horizon.example/b", {}, extended);
  expect(dns.resolve4).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1000);
  await fetch("https://bounded-horizon.example/c", {}, extended);
  expect(dns.resolve4).toHaveBeenCalledTimes(2);
  await fetch("https://bounded-horizon.example/d", {}, { validationReuseMs: 30000 });
  expect(dns.resolve4).toHaveBeenCalledTimes(3);
});

it.each(["private", "mixed"])(
  "blocks fresh socket DNS with %s addresses after fifteen seconds of extended reuse",
  async (kind) => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const candidates: LookupAddress[] = [{ address: "127.0.0.1", family: 4 }];
    if (kind === "mixed") candidates.unshift({ address: "93.184.216.34", family: 4 });
    const resolver = vi.fn((_host: string, _options: unknown, cb: (e: null, a: LookupAddress[]) => void) =>
      queueMicrotask(() => cb(null, candidates)),
    );
    const fetch = createGuardedHttpFetcher(resolver as unknown as typeof systemLookup);
    const options = { reuseValidation: true, validationReuseMs: 30000 };
    await fetch(`http://${kind}.extended-rebind.example/a`, {}, options);
    await vi.advanceTimersByTimeAsync(15000);
    const actual = await vi.importActual<typeof import("undici")>("undici");
    transport.mockImplementation(actual.fetch);
    const error = await fetch(
      `http://${kind}.extended-rebind.example/b`,
      { signal: AbortSignal.timeout(1000) },
      options,
    ).catch((e) => e);
    expect(isGuardedFetchRejection(error)).toBe(true);
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(dns.resolve4).toHaveBeenCalledTimes(1);
  },
);

it("avoids a repeated two-second DNS precheck with identical delayed DNS and HTTP fixtures", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  transport.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(new Response("fixture")), 200)));
  const measure = async (validationReuseMs: number) => {
    vi.mocked(dns.resolve4)
      .mockReset()
      .mockResolvedValueOnce(["93.184.216.34"] as never)
      .mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(["93.184.216.34"]), 2000)) as never);
    const fetch = createGuardedHttpFetcher();
    const options = { reuseValidation: true, validationReuseMs };
    const warmup = fetch("https://paired-horizon.example/warmup", {}, options);
    await vi.advanceTimersByTimeAsync(200);
    await (await warmup).text();
    await vi.advanceTimersByTimeAsync(15000);
    const timing = createProviderTimings();
    const start = performance.now();
    const pending = withProviderTimings(timing, async () => {
      await (await fetch("https://paired-horizon.example/repeat", {}, options)).text();
      return performance.now() - start;
    });
    await vi.advanceTimersByTimeAsync(2200);
    return { elapsed: await pending, phase: snapshotProviderTimings(timing) };
  };
  const control = await measure(10000),
    improved = await measure(30000);
  expect(control.elapsed).toBe(2200);
  expect(control.phase).toMatchObject({ urlValidationMs: 2000, dns4Ms: 2000 });
  expect(improved.elapsed).toBe(200);
  expect(improved.phase).toMatchObject({ urlValidationMs: 0 });
  expect(improved.phase).not.toHaveProperty("dns4Ms");
});

beforeEach(() => {
  vi.spyOn(dns, "resolve4").mockResolvedValue(["93.184.216.34"] as never);
  vi.spyOn(dns, "resolve6").mockResolvedValue([] as never);
  transport.mockReset().mockImplementation(async () => new Response("fixture"));
});
afterEach(async () => {
  vi.useRealTimers();
  await closeGuardedHttpAgents();
  vi.restoreAllMocks();
});

it("reuses successful provider prevalidation across paths, expires at ten seconds without sliding hits", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  const fetch = createGuardedHttpFetcher();
  await fetch("https://fixture.example/first", {}, reuse);
  await vi.advanceTimersByTimeAsync(9000);
  await fetch("https://fixture.example/second", {}, reuse);
  expect(dns.resolve4).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1000);
  await fetch("https://fixture.example/third", {}, reuse);
  expect(dns.resolve4).toHaveBeenCalledTimes(2);
});

it("keeps default content requests fresh and isolates origins and fetcher instances", async () => {
  const fetch = createGuardedHttpFetcher();
  await fetch("https://fixture.example/a", {}, reuse);
  await fetch("https://fixture.example/b");
  await fetch("https://other.example/a", {}, reuse);
  await createGuardedHttpFetcher()("https://fixture.example/a", {}, reuse);
  expect(dns.resolve4).toHaveBeenCalledTimes(4);
});

it("evicts old entries beyond 128 origins", async () => {
  const fetch = createGuardedHttpFetcher();
  for (let i = 0; i < 129; i++) await fetch(`https://host${i}.example/a`, {}, reuse);
  await fetch("https://host0.example/b", {}, reuse);
  expect(dns.resolve4).toHaveBeenCalledTimes(130);
});

it("does not cache denial or abort, and never authorizes malformed/protocol/literal URLs", async () => {
  const reuse = { reuseValidation: true, validationReuseMs: 30000 };
  const fetch = createGuardedHttpFetcher();
  vi.mocked(dns.resolve4).mockResolvedValueOnce(["127.0.0.1"] as never);
  await expect(fetch("https://fixture.example/a", {}, reuse)).rejects.toThrow("blocked");
  await fetch("https://fixture.example/b", {}, reuse);
  expect(dns.resolve4).toHaveBeenCalledTimes(2);
  const controller = new AbortController();
  controller.abort(new Error("cancelled fixture"));
  await expect(fetch("https://fixture.example/c", { signal: controller.signal }, reuse)).rejects.toThrow(
    "cancelled fixture",
  );
  for (const url of ["bad URL", "file:///secret", "http://127.0.0.1/a", "http://[::ffff:7f00:1]/a"]) {
    await expect(fetch(url, {}, reuse)).rejects.toThrow("blocked");
  }
  expect(transport).toHaveBeenCalledTimes(1);
});

it("blocks a real new socket rebinding to private/mixed peers even on a cached precheck", async () => {
  const resolver = ((_host: string, _options: unknown, cb: (e: null, a: LookupAddress[]) => void) =>
    queueMicrotask(() =>
      cb(null, [
        { address: "93.184.216.34", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ]),
    )) as typeof systemLookup;
  const fetch = createGuardedHttpFetcher(resolver);
  await fetch("http://rebinding.example/a", {}, reuse);
  const actual = await vi.importActual<typeof import("undici")>("undici");
  transport.mockImplementation(actual.fetch);
  const error = await fetch("http://rebinding.example/b", { signal: AbortSignal.timeout(1000) }, reuse).catch((e) => e);
  expect(isGuardedFetchRejection(error)).toBe(true);
  expect(dns.resolve4).toHaveBeenCalledTimes(1);
});

it("opts provider HTML hops into reuse and avoids a second 900-ms DNS precheck", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.mocked(dns.resolve4).mockImplementation(
    () => new Promise((resolve) => setTimeout(() => resolve(["93.184.216.34"]), 900)) as never,
  );
  const first = fetchSearchHtml("bing", "https://provider-control.example/search?a", { acceptLanguage: "en" });
  await vi.advanceTimersByTimeAsync(900);
  await first;
  const start = performance.now();
  const second = fetchSearchHtml("marginalia", "https://provider-control.example/continue", { acceptLanguage: "en" });
  await vi.advanceTimersByTimeAsync(0);
  expect(await Promise.race([second, Promise.resolve("pending")])).toBe("fixture");
  expect(performance.now() - start).toBe(0);
  expect(dns.resolve4).toHaveBeenCalledTimes(1);
});

it("does not let late aborted DNS completion populate reusable authorization", async () => {
  const fetch = createGuardedHttpFetcher();
  let complete!: (addresses: string[]) => void;
  vi.mocked(dns.resolve4).mockImplementationOnce(
    () =>
      new Promise<string[]>((resolve) => {
        complete = resolve;
      }) as never,
  );
  const controller = new AbortController();
  const pending = fetch(
    "https://aborted.example/first",
    { signal: controller.signal },
    { ...reuse, validationReuseMs: 30000 },
  ).catch((e) => e);
  controller.abort(new Error("caller cancelled"));
  expect(await pending).toBe(controller.signal.reason);
  complete(["93.184.216.34"]);
  await Promise.resolve();
  await fetch("https://aborted.example/second", {}, { ...reuse, validationReuseMs: 30000 });
  expect(dns.resolve4).toHaveBeenCalledTimes(2);
  expect(transport).toHaveBeenCalledTimes(1);
});

it("keeps Marginalia's actual waited continuation inside its original 2500-ms budget under delayed DNS", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.mocked(dns.resolve4).mockImplementation(
    () => new Promise((resolve) => setTimeout(() => resolve(["93.184.216.34"]), 900)) as never,
  );
  const wait = readFileSync(new URL("./fixtures/marginalia-wait.html", import.meta.url), "utf8");
  const results = readFileSync(new URL("./fixtures/marginalia-results.html", import.meta.url), "utf8");
  transport.mockResolvedValueOnce(new Response(wait)).mockResolvedValueOnce(new Response(results));
  const pending = searchMarginalia("fixture", { acceptLanguage: "en", market: "en-US" });
  await vi.advanceTimersByTimeAsync(1900);
  expect(await pending).not.toHaveLength(0);
  expect(dns.resolve4).toHaveBeenCalledTimes(1);
  expect(transport).toHaveBeenCalledTimes(2);
  expect(performance.now()).toBe(1900);
});
