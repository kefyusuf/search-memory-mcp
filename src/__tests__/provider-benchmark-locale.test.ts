import { describe, expect, it, vi } from "vitest";
import { resolveBenchmarkLocale, runProviderBaseline, runProviderBenchmark } from "../eval/provider-benchmark.js";
import type { SearchProvider } from "../providers/base.js";
import { resolveSearchLocale } from "../search-utils.js";

const options = { mode: "fallback" as const, repeats: 1, maxAttempts: 4, delayMs: 0 };
const fixture = [
  ["en", "en-US", "en-US,en;q=0.9"],
  ["tr", "tr-TR", "tr-TR,tr;q=0.9,en;q=0.7"],
  ["de", "de-DE", "de-DE,de;q=0.9,en;q=0.7"],
  ["fr", "fr-FR", "fr-FR,fr;q=0.9,en;q=0.7"],
  ["es", "es-ES", "es-ES,es;q=0.9,en;q=0.7"],
  ["it", "it-IT", "it-IT,it;q=0.9,en;q=0.7"],
  ["pt", "pt-PT", "pt-PT,pt;q=0.9,en;q=0.7"],
  ["nl", "nl-NL", "nl-NL,nl;q=0.9,en;q=0.7"],
] as const;

describe("explicit benchmark language labels", () => {
  it.each(fixture)(
    "honors %s on ASCII input and exports the exact resolved request locale",
    async (language, market, acceptLanguage) => {
      const execute = vi.fn<SearchProvider["execute"]>(async () => []);
      const report = await runProviderBaseline({
        ...options,
        providers: [{ name: "synthetic", execute }],
        queries: [{ query: "SQLite WAL yedekleme belgeleri", locale: language }],
      });
      expect(execute.mock.calls[0]?.[1]).toEqual({ market, acceptLanguage });
      const expected = { language, market, acceptLanguage, source: "fixture" };
      expect(report.attempts[0]).toHaveProperty("locale", expected);
      expect(report.runs[0]).toHaveProperty("locale", expected);
      // Version 3 adds wait/continuation observations while retaining the explicit locale contract.
      expect(report.evidenceVersion).toBe(3);
      const legacy = await runProviderBenchmark({
        providers: [{ name: "synthetic", execute }],
        queries: [{ query: "ASCII query", locale: language }],
        delayMs: 0,
      });
      expect(execute.mock.calls[1]?.[1]).toEqual({ market, acceptLanguage });
      expect(legacy[0]).toHaveProperty("locale", expected);
    },
  );

  it("retains the existing eight detector labels and their Latin-script aliases", () => {
    for (const [label, language] of [
      ["eng", "en"],
      ["tur", "tr"],
      ["deu", "de"],
      ["fra", "fr"],
      ["spa", "es"],
      ["ita", "it"],
      ["por", "pt"],
      ["nld", "nl"],
    ]) {
      expect(resolveBenchmarkLocale("ASCII query", label)).toEqual(resolveBenchmarkLocale("ASCII query", language));
      expect(resolveBenchmarkLocale("ASCII query", `${label}_Latn`)).toEqual(
        resolveBenchmarkLocale("ASCII query", language),
      );
    }
  });

  it("honors explicit English over a Turkish heuristic and retains detector-label compatibility", async () => {
    for (const label of ["en", "eng", "eng_Latn", " ENG_latn "]) {
      const execute = vi.fn<SearchProvider["execute"]>(async () => []);
      const attempts = await runProviderBenchmark({
        providers: [{ name: "synthetic", execute }],
        queries: [{ query: "altın fiyat", locale: label }],
        delayMs: 0,
      });
      expect(execute.mock.calls[0]?.[1]).toEqual({ market: "en-US", acceptLanguage: "en-US,en;q=0.9" });
      expect(attempts[0]).toHaveProperty("locale", {
        language: "en",
        market: "en-US",
        acceptLanguage: "en-US,en;q=0.9",
        source: "fixture",
      });
    }
  });

  it("shares the resolved label through fallback and repetition, including backoff attempts", async () => {
    const first = vi.fn<SearchProvider["execute"]>(async () => {
      throw new Error("synthetic failure");
    });
    const second = vi.fn<SearchProvider["execute"]>(async () => []);
    const report = await runProviderBaseline({
      ...options,
      repeats: 6,
      maxAttempts: 12,
      providers: [
        { name: "first", execute: first },
        { name: "second", execute: second },
      ],
      queries: [{ query: "ASCII query", locale: "tur_Latn" }],
    });
    expect(report.attempts.at(-2)?.status).toBe("backoff");
    expect(report.attempts.every((row) => "locale" in row && row.locale.market === "tr-TR")).toBe(true);
    expect(first.mock.calls.every((args) => args[1]?.market === "tr-TR")).toBe(true);
    expect(second.mock.calls.every((args) => args[1]?.market === "tr-TR")).toBe(true);
  });

  it.each(["xx", "en-US", "", "tur_Arab", "Bearer SECRET C:\\private", "https://user:key@example.org"])(
    "refuses unsupported labels before any query is sent",
    async (label) => {
      const execute = vi.fn<SearchProvider["execute"]>(async () => []);
      const providers = [{ name: "synthetic", execute }];
      const queries = [
        { query: "first", locale: "en" },
        { query: "second", locale: label },
      ];
      await expect(runProviderBaseline({ ...options, providers, queries })).rejects.toThrow(
        /^Unsupported benchmark language label$/,
      );
      await expect(runProviderBenchmark({ providers, queries, delayMs: 0 })).rejects.toThrow(
        /^Unsupported benchmark language label$/,
      );
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it("labels omitted-locale heuristics explicitly and leaves production detector behavior unchanged", async () => {
    const execute = vi.fn<SearchProvider["execute"]>(async () => []);
    const report = await runProviderBaseline({
      ...options,
      providers: [{ name: "synthetic", execute }],
      queries: [{ query: "ASCII query" }, { query: "altın fiyat" }],
    });
    expect(report.attempts.map((row) => ("locale" in row ? row.locale : null))).toEqual([
      { language: "en", market: "en-US", acceptLanguage: "en-US,en;q=0.9", source: "heuristic" },
      { language: "tr", market: "tr-TR", acceptLanguage: "tr-TR,tr;q=0.9,en;q=0.7", source: "heuristic" },
    ]);
    expect(resolveSearchLocale("ASCII query", "tr").market).toBe("en-US");
    expect(resolveSearchLocale("ASCII query", "tur_Latn").market).toBe("tr-TR");
  });
});
