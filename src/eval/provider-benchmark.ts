import type { SearchProvider } from "../providers/base.js";
import { ProviderHealthTracker } from "../providers/health.js";
import { executeProviderSearch, type ProviderAttempt } from "../search/executor.js";
import { resolveSearchLocale, type SearchLocale } from "../search-utils.js";

export type BenchmarkQuery = { query: string; locale?: string };

export type BenchmarkLocale = SearchLocale & { language: string; source: "fixture" | "heuristic" };
export type BenchmarkAttempt = ProviderAttempt & { locale: BenchmarkLocale };

/** Benchmark fixture labels are a separate input contract from production detector labels. */
export function resolveBenchmarkLocale(query: string, label?: string): BenchmarkLocale {
  const aliases: Record<string, string> = {
    en: "eng",
    tr: "tur",
    de: "deu",
    fr: "fra",
    es: "spa",
    it: "ita",
    pt: "por",
    nl: "nld",
  };
  let detector: string | undefined;
  if (label !== undefined) {
    const normalized = typeof label === "string" ? label.trim().toLowerCase() : "";
    const primary = normalized.replace(/_latn$/, "");
    detector = Object.hasOwn(aliases, normalized)
      ? aliases[normalized]
      : Object.values(aliases).find((value) => value === primary);
    if (!detector) throw new Error("Unsupported benchmark language label");
  }
  const locale = resolveSearchLocale(query, detector);
  return { ...locale, language: locale.market.slice(0, 2), source: label === undefined ? "heuristic" : "fixture" };
}

export type BaselineAttempt = BenchmarkAttempt & {
  queryId: string;
  repetition: number;
  phase: "first-use" | "repeat-use" | "continuation";
  startedAt: string;
  finishedAt: string;
};

/** Bounded, sequential observation of the existing executor, without changing routing policy. */
export async function runProviderBaseline({
  providers,
  queries,
  mode,
  repeats,
  maxAttempts,
  delayMs,
  healthTracker = new ProviderHealthTracker(),
  sleep = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
}: {
  providers: SearchProvider[];
  queries: BenchmarkQuery[];
  mode: "isolated" | "fallback";
  repeats: number;
  maxAttempts: number;
  delayMs: number;
  /** Allows controlled replay with prior observations but cold provider caches. */
  healthTracker?: ProviderHealthTracker;
  sleep?: (ms: number) => Promise<void>;
}) {
  if (
    !providers.length ||
    !queries.length ||
    new Set(providers.map((p) => p.name)).size !== providers.length ||
    !["isolated", "fallback"].includes(mode) ||
    !Number.isInteger(repeats) ||
    repeats < 1 ||
    repeats > 10 ||
    !Number.isInteger(maxAttempts) ||
    maxAttempts < 1 ||
    maxAttempts > 100 ||
    providers.length * queries.length * repeats > maxAttempts ||
    !Number.isFinite(delayMs) ||
    delayMs < 0
  ) {
    throw new Error("Invalid benchmark attempt budget or configuration");
  }
  // Resolve every label before starting: a later invalid fixture must not cause partial live traffic.
  const resolvedQueries = queries.map(({ query, locale }) => ({
    query,
    locale: resolveBenchmarkLocale(query, locale),
  }));
  const startedAt = new Date().toISOString();
  const attempts: BaselineAttempt[] = [];
  const runs: Array<{
    queryId: string;
    repetition: number;
    startedAt: string;
    finishedAt: string;
    durationMs: number;
    pacingMs: number;
    durationMsExcludingPacing: number;
    outcome: string;
    resultCount: number;
    locale: BenchmarkLocale;
  }> = [];
  const uses = new Map<string, number>();
  const starts = new Map<string, string>();
  let first = true;
  let pacingMs = 0;
  const paced = providers.map((provider) => {
    const pacedExecute =
      (execute: SearchProvider["execute"]): SearchProvider["execute"] =>
      async (...args) => {
        if (!first && delayMs > 0) {
          const pacingStart = performance.now();
          await sleep(delayMs);
          pacingMs += performance.now() - pacingStart;
        }
        first = false;
        starts.set(provider.name, new Date().toISOString());
        return execute.call(provider, ...args);
      };
    return {
      ...provider,
      execute: pacedExecute(provider.execute),
      ...(provider.executeWithDeferredWait
        ? { executeWithDeferredWait: pacedExecute(provider.executeWithDeferredWait) }
        : {}),
    };
  });
  for (let repetition = 1; repetition <= repeats; repetition++) {
    for (const [index, { query, locale }] of resolvedQueries.entries()) {
      const queryId = `q${String(index + 1).padStart(3, "0")}`;
      for (const group of mode === "isolated" ? paced.map((p) => [p]) : [paced]) {
        const offset = attempts.length;
        const runStarted = new Date().toISOString();
        const clock = performance.now();
        const pacingBefore = pacingMs;
        const results = await executeProviderSearch({
          providers: group,
          query,
          locale: { market: locale.market, acceptLanguage: locale.acceptLanguage },
          strategy: "fallback",
          healthTracker,
          onAttempt: (attempt) => {
            const count = uses.get(attempt.provider) ?? 0;
            if (attempt.status !== "backoff" && !attempt.cachedEmpty && !attempt.resumed)
              uses.set(attempt.provider, count + 1);
            const finishedAt = new Date().toISOString();
            const attemptStarted = attempt.resumed
              ? new Date(Date.parse(finishedAt) - attempt.durationMs).toISOString()
              : attempt.status === "backoff" || attempt.cachedEmpty
                ? finishedAt
                : (starts.get(attempt.provider) ?? finishedAt);
            attempts.push({
              ...attempt,
              durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(attemptStarted)),
              ...(attempt.error ? { error: safeBenchmarkError(attempt.error) } : {}),
              queryId,
              repetition,
              locale: { ...locale },
              phase: attempt.resumed ? "continuation" : count === 0 ? "first-use" : "repeat-use",
              startedAt: attemptStarted,
              finishedAt,
            });
          },
        });
        const rows = attempts.slice(offset);
        const failed = rows.some((row) => row.status === "error" || row.status === "backoff");
        const handedOff = rows.some((row) => row.status === "deferred");
        const outcome = results.length
          ? rows.length === 1
            ? "ok"
            : failed
              ? "recovered-error"
              : handedOff
                ? "recovered-deferred"
                : "recovered-empty"
          : failed
            ? rows.every((row) => row.status === "backoff")
              ? "unavailable"
              : "error"
            : "empty";
        const elapsed = Math.round(performance.now() - clock);
        const runPacingMs = Math.min(elapsed, Math.round(pacingMs - pacingBefore));
        runs.push({
          queryId,
          repetition,
          startedAt: runStarted,
          finishedAt: new Date().toISOString(),
          durationMs: elapsed,
          pacingMs: runPacingMs,
          durationMsExcludingPacing: elapsed - runPacingMs,
          outcome,
          resultCount: results.length,
          locale: { ...locale },
        });
      }
    }
  }
  return {
    evidenceVersion: 3,
    startedAt,
    finishedAt: new Date().toISOString(),
    mode,
    concurrency: 1,
    repeats,
    maxAttempts,
    delayMs,
    attempts,
    runs,
    sli: {
      resultfulRuns: runs.filter((run) => run.resultCount > 0).length,
      completedWithoutProviderError: runs.filter((run) =>
        ["ok", "empty", "recovered-empty", "recovered-deferred"].includes(run.outcome),
      ).length,
      emptyRuns: runs.filter((run) => run.outcome === "empty").length,
      errorRuns: runs.filter((run) => ["error", "unavailable"].includes(run.outcome)).length,
      recoveredEmptyRuns: runs.filter((run) => run.outcome === "recovered-empty").length,
      recoveredDeferredRuns: runs.filter((run) => run.outcome === "recovered-deferred").length,
      recoveredErrorRuns: runs.filter((run) => run.outcome === "recovered-error").length,
      totalRuns: runs.length,
      resultfulRate: runs.filter((run) => run.resultCount > 0).length / runs.length,
      resultfulRunP95MsIncludingPacing: percentile(
        runs
          .filter((run) => run.resultCount > 0)
          .map((run) => run.durationMs)
          .sort((a, b) => a - b),
        0.95,
      ),
      resultfulRunP95MsExcludingPacing: percentile(
        runs
          .filter((run) => run.resultCount > 0)
          .map((run) => run.durationMsExcludingPacing)
          .sort((a, b) => a - b),
        0.95,
      ),
    },
    summary: summarizeProviderBenchmark(attempts),
  };
}

function safeBenchmarkError(error: string): string {
  if (/returned a challenge page$/.test(error) || error === "marginalia served a bot-check page") return "challenge";
  if (/returned an unrecognized response$/.test(error)) return "unrecognized-response";
  const status = /\bHTTP (\d{3})\b/.exec(error)?.[1];
  if (status) return `HTTP ${status}`;
  if (/benchmark-network-limit/.test(error)) return "network-budget-exhausted";
  if (/timeout|timed out/i.test(error)) return "timeout";
  return "provider-error";
}

export type ProviderBenchmarkSummary = {
  provider: string;
  attempts: number;
  ok: number;
  empty: number;
  error: number;
  backoff: number;
  cachedEmpty: number;
  deferred?: number;
  resumed?: number;
  successRate: number;
  p50Ms: number;
  p95Ms: number;
  avgResults: number;
  topErrors: Array<{ error: string; count: number }>;
};

/**
 * Runs each query against each provider on its own, so one provider's failure
 * never hides another's. A fresh health tracker per call keeps backoff from
 * skipping providers mid-run; requests are paced by delayMs.
 */
export async function runProviderBenchmark({
  providers,
  queries,
  delayMs = 1500,
  sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  onAttempt,
}: {
  providers: SearchProvider[];
  queries: BenchmarkQuery[];
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Called after each provider call, for example to save the raw page of an empty result. */
  onAttempt?: (attempt: BenchmarkAttempt, query: string) => void | Promise<void>;
}): Promise<BenchmarkAttempt[]> {
  const resolvedQueries = queries.map(({ query, locale }) => ({
    query,
    locale: resolveBenchmarkLocale(query, locale),
  }));
  const attempts: BenchmarkAttempt[] = [];
  let first = true;
  for (const { query, locale } of resolvedQueries) {
    for (const provider of providers) {
      if (!provider.hasCachedEmpty?.(query, locale)) {
        if (!first && delayMs > 0) await sleep(delayMs);
        first = false;
      }
      await executeProviderSearch({
        providers: [provider],
        query,
        locale: { market: locale.market, acceptLanguage: locale.acceptLanguage },
        strategy: "fallback",
        healthTracker: new ProviderHealthTracker(),
        onAttempt: (attempt) => attempts.push({ ...attempt, locale: { ...locale } }),
      });
      if (onAttempt) await onAttempt(attempts[attempts.length - 1], query);
    }
  }
  return attempts;
}

/** Nearest-rank percentile of an ascending list. */
function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

export function summarizeProviderBenchmark(attempts: ProviderAttempt[]): ProviderBenchmarkSummary[] {
  const byProvider = new Map<string, ProviderAttempt[]>();
  for (const attempt of attempts) {
    byProvider.set(attempt.provider, [...(byProvider.get(attempt.provider) ?? []), attempt]);
  }

  return [...byProvider.entries()]
    .map(([provider, rows]) => {
      const count = (status: ProviderAttempt["status"]) => rows.filter((row) => row.status === status).length;
      const durations = rows.map((row) => row.durationMs).sort((a, b) => a - b);
      const errors = new Map<string, number>();
      for (const row of rows) {
        if (row.error) errors.set(row.error, (errors.get(row.error) ?? 0) + 1);
      }
      return {
        provider,
        attempts: rows.length,
        ok: count("ok"),
        empty: count("empty"),
        error: count("error"),
        backoff: count("backoff"),
        cachedEmpty: rows.filter((row) => row.cachedEmpty).length,
        ...(count("deferred") ? { deferred: count("deferred") } : {}),
        ...(rows.some((row) => row.resumed) ? { resumed: rows.filter((row) => row.resumed).length } : {}),
        successRate: count("ok") / rows.length,
        p50Ms: percentile(durations, 0.5),
        p95Ms: percentile(durations, 0.95),
        avgResults: rows.reduce((sum, row) => sum + row.resultCount, 0) / rows.length,
        topErrors: [...errors.entries()]
          .map(([error, errorCount]) => ({ error, count: errorCount }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 3),
      };
    })
    .sort((a, b) => a.provider.localeCompare(b.provider));
}

export function formatProviderBenchmarkReport(
  summary: ProviderBenchmarkSummary[],
  { queries, date }: { queries: number; date: string },
): string {
  const rows = summary.map((row) =>
    [
      row.provider,
      row.attempts,
      row.ok,
      row.empty,
      row.error,
      row.cachedEmpty,
      `${Math.round(row.successRate * 100)}%`,
      row.p50Ms,
      row.p95Ms,
      row.topErrors.map(({ error, count }) => `${error.replaceAll("|", "/")} (${count})`).join("; ") || "-",
    ].join(" | "),
  );
  return [
    `Provider benchmark, ${date}: ${queries} queries per provider.`,
    "",
    "| Provider | Attempts | OK | Empty | Error | Cached empty | Success | p50 ms | p95 ms | Top errors |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map((row) => `| ${row} |`),
    ...summary
      .filter((row) => row.deferred || row.resumed)
      .map(
        (row) =>
          `Wait handoff observations (not empty/outage): ${row.provider}: deferred=${row.deferred ?? 0}, continuations=${row.resumed ?? 0}.`,
      ),
  ].join("\n");
}
