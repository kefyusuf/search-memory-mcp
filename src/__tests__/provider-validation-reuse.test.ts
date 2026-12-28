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

const transport = vi.hoisted(() => vi.fn());
vi.mock("undici", async (original) => ({ ...(await original<typeof import("undici")>()), fetch: transport }));
const reuse = { reuseValidation: true };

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
  const pending = fetch("https://aborted.example/first", { signal: controller.signal }, reuse).catch((e) => e);
  controller.abort(new Error("caller cancelled"));
  expect(await pending).toBe(controller.signal.reason);
  complete(["93.184.216.34"]);
  await Promise.resolve();
  await fetch("https://aborted.example/second", {}, reuse);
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
