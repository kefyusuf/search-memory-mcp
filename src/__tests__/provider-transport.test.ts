import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchLocale } from "../search-utils.js";

// Mock the guarded transport boundary; the guard itself has socket-level tests
// (guarded-fetch.test.ts). Here we verify provider wiring, redirect policy and
// body budgets at the provider seam.
const { guardedFetchMock } = vi.hoisted(() => ({ guardedFetchMock: vi.fn() }));
vi.mock("../security/guarded-fetch.js", () => ({
  guardedHttpFetch: guardedFetchMock,
  isGuardedFetchRejection: () => false,
}));

import { searchDDG } from "../providers/duckduckgo.js";

const locale: SearchLocale = { acceptLanguage: "en-US,en;q=0.9", market: "en-US" };
const rawFetch = vi.fn(() => {
  throw new Error("provider used raw global fetch instead of the guarded transport");
});

beforeEach(() => {
  guardedFetchMock.mockReset();
  rawFetch.mockClear();
  vi.stubGlobal("fetch", rawFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("provider guarded transport", () => {
  it("routes scraper requests through the guarded fetcher, never raw fetch", async () => {
    guardedFetchMock.mockResolvedValue(new Response("<html><body>no results</body></html>", { status: 200 }));
    await searchDDG("test query", locale);
    expect(guardedFetchMock).toHaveBeenCalledTimes(1);
    expect(String(guardedFetchMock.mock.calls[0][0])).toContain("lite.duckduckgo.com");
    expect(rawFetch).not.toHaveBeenCalled();
  });

  it("blocks cross-origin redirects without fetching the target", async () => {
    guardedFetchMock.mockResolvedValue(
      new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } }),
    );
    await expect(searchDDG("test query", locale)).rejects.toThrow(/redirect blocked/);
    expect(guardedFetchMock).toHaveBeenCalledTimes(1);
  });

  it("blocks https-to-http downgrades even on the same host", async () => {
    guardedFetchMock.mockResolvedValue(
      new Response(null, { status: 302, headers: { location: "http://lite.duckduckgo.com/lite/?q=x" } }),
    );
    await expect(searchDDG("test query", locale)).rejects.toThrow(/redirect blocked/);
    expect(guardedFetchMock).toHaveBeenCalledTimes(1);
  });

  it("follows same-origin https redirects", async () => {
    guardedFetchMock
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "https://lite.duckduckgo.com/lite/?q=test+query&kl=us" },
        }),
      )
      .mockResolvedValueOnce(new Response("<html><body>No results</body></html>", { status: 200 }));
    await searchDDG("test query", locale);
    expect(guardedFetchMock).toHaveBeenCalledTimes(2);
  });

  it("aborts redirect chains beyond the hop limit", async () => {
    guardedFetchMock.mockResolvedValue(
      new Response(null, { status: 302, headers: { location: "https://lite.duckduckgo.com/lite/?q=loop" } }),
    );
    await expect(searchDDG("test query", locale)).rejects.toThrow(/redirect limit/);
    expect(guardedFetchMock).toHaveBeenCalledTimes(4);
  });

  it("aborts bodies that exceed the byte budget", async () => {
    guardedFetchMock.mockResolvedValue(new Response("x".repeat(2 * 1024 * 1024 + 1), { status: 200 }));
    await expect(searchDDG("test query", locale)).rejects.toThrow(/too large/);
  });
});
