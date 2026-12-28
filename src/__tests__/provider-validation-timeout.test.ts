import { promises as dns } from "node:dns";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fetchSearchHtml } from "../providers/shared.js";
import { closeGuardedHttpAgents } from "../security/guarded-fetch.js";

const transport = vi.hoisted(() => vi.fn());
vi.mock("undici", async (original) => ({ ...(await original<typeof import("undici")>()), fetch: transport }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.spyOn(dns, "resolve4").mockResolvedValue(["93.184.216.34"] as never);
  vi.spyOn(dns, "resolve6").mockResolvedValue([] as never);
  transport.mockReset().mockImplementation(async () => new Response("fixture"));
});
afterEach(async () => {
  await closeGuardedHttpAgents();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each(["duckduckgo", "marginalia"])(
  "bounds %s prevalidation without dispatch or late cache admission",
  async (provider) => {
    let complete!: (value: string[]) => void;
    vi.mocked(dns.resolve4).mockImplementationOnce(
      () =>
        new Promise<string[]>((resolve) => {
          complete = resolve;
        }) as never,
    );
    const url = `https://${provider}.timeout.example/search`;
    const outcome = fetchSearchHtml(provider, url, { acceptLanguage: "en" }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(999);
    expect(transport).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toMatchObject({ name: "ProviderValidationTimeoutError" });
    expect(performance.now()).toBe(1000);
    complete(["93.184.216.34"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(transport).not.toHaveBeenCalled();
    expect(await fetchSearchHtml(provider, url, { acceptLanguage: "en" })).toBe("fixture");
    expect(dns.resolve4).toHaveBeenCalledTimes(2);
    expect(transport).toHaveBeenCalledTimes(1);
  },
);

it("leaves Bing validation unbounded by the optional provider precheck limit", async () => {
  vi.mocked(dns.resolve4).mockImplementationOnce(
    () => new Promise((resolve) => setTimeout(() => resolve(["93.184.216.34"]), 2000)) as never,
  );
  const pending = fetchSearchHtml("bing", "https://bing.timeout.example/search", { acceptLanguage: "en" });
  await vi.advanceTimersByTimeAsync(2000);
  expect(await pending).toBe("fixture");
  expect(transport).toHaveBeenCalledTimes(1);
});

it("ends the precheck timer before a slow successful HTTP response", async () => {
  transport.mockImplementationOnce(
    () => new Promise((resolve) => setTimeout(() => resolve(new Response("slow body")), 1500)),
  );
  const pending = fetchSearchHtml("marginalia", "https://fast.timeout.example/search", { acceptLanguage: "en" });
  await vi.advanceTimersByTimeAsync(1500);
  expect(await pending).toBe("slow body");
});

it("preserves caller cancellation and denies late cache insertion", async () => {
  let complete!: (value: string[]) => void;
  vi.mocked(dns.resolve4).mockImplementationOnce(
    () =>
      new Promise<string[]>((resolve) => {
        complete = resolve;
      }) as never,
  );
  const controller = new AbortController();
  const url = "https://cancel.timeout.example/search";
  const pending = fetchSearchHtml("duckduckgo", url, { acceptLanguage: "en" }, { signal: controller.signal }).catch(
    (e) => e,
  );
  controller.abort(new Error("caller cancelled"));
  expect(await pending).toBe(controller.signal.reason);
  complete(["93.184.216.34"]);
  await vi.advanceTimersByTimeAsync(1100);
  expect(transport).not.toHaveBeenCalled();
  await fetchSearchHtml("duckduckgo", url, { acceptLanguage: "en" });
  expect(dns.resolve4).toHaveBeenCalledTimes(2);
});

it("waits for both DNS families and rejects a private answer before the deadline", async () => {
  vi.mocked(dns.resolve6).mockImplementationOnce(
    () => new Promise((resolve) => setTimeout(() => resolve(["::1"]), 900)) as never,
  );
  const pending = fetchSearchHtml("marginalia", "https://mixed.timeout.example/search", { acceptLanguage: "en" }).catch(
    (e) => e,
  );
  await vi.advanceTimersByTimeAsync(899);
  expect(transport).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(await pending).toMatchObject({ name: "BlockedFetchUrlError" });
  expect(transport).not.toHaveBeenCalled();
});

it("reuses a completed precheck on a same-origin redirect and blocks cross-origin redirects", async () => {
  transport.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "/next" } }));
  expect(await fetchSearchHtml("duckduckgo", "https://redirect.timeout.example/search", { acceptLanguage: "en" })).toBe(
    "fixture",
  );
  expect(dns.resolve4).toHaveBeenCalledTimes(1);
  expect(transport).toHaveBeenCalledTimes(2);
  transport.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://other.example/" } }));
  await expect(
    fetchSearchHtml("duckduckgo", "https://redirect.timeout.example/search", { acceptLanguage: "en" }),
  ).rejects.toThrow("cross-origin");
  expect(transport).toHaveBeenCalledTimes(3);
});
