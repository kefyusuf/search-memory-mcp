#!/usr/bin/env node
// Explicit live qualification. No automatic telemetry or raw response dumps.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { validateLiveBudget } from "./provider-benchmark-controls.mjs";

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      live: { type: "boolean", default: false },
      limit: { type: "string", default: "3" },
      delay: { type: "string", default: "1500" },
      repeats: { type: "string", default: "1" },
      mode: { type: "string", default: "isolated" },
      concurrency: { type: "string", default: "1" },
      "max-requests": { type: "string" },
      "spend-cap-usd": { type: "string" },
      "paid-request-usd": { type: "string" },
      json: { type: "string" },
    },
  });
  const providers = (process.env.SEARCH_PROVIDERS ?? "duckduckgo,marginalia,bing")
    .split(",")
    .map((p) => p.trim().toLowerCase());
  assert(!values.json || !existsSync(values.json), "Output must be a new file");
  const maxRequests = Number(values["max-requests"]);
  const delayMs = Number(values.delay);
  const budget = validateLiveBudget({
    live: values.live,
    maxRequests,
    concurrency: Number(values.concurrency),
    delayMs,
    providers,
    env: process.env,
    spendCapUsd: Number(values["spend-cap-usd"]),
    paidRequestUsd: Number(values["paid-request-usd"]),
  });
  const limit = Number(values.limit),
    repeats = Number(values.repeats);
  assert(Number.isSafeInteger(limit) && limit > 0 && limit <= 50, "Invalid query limit");
  assert(Number.isSafeInteger(repeats) && repeats > 0 && repeats <= 10, "Invalid repetition count");
  assert(["isolated", "fallback"].includes(values.mode), "Invalid benchmark mode");
  assert(positionals.length <= 1, "Only one corpus is supported");
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const raw = readFileSync(positionals[0] ?? join(root, "evals/providers/queries.jsonl"), "utf8");
  const queries = raw
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line))
    .slice(0, limit);
  assert(
    queries.length &&
      queries.every(
        (q) =>
          typeof q.query === "string" &&
          q.query.trim() &&
          q.query.length <= 500 &&
          (q.locale === undefined || typeof q.locale === "string"),
      ),
    "Invalid query corpus",
  );
  assert(queries.length * providers.length * repeats <= maxRequests, "Attempt plan exceeds request budget");
  const load = (path) => import(pathToFileURL(join(root, "build", path)).href);
  const { buildProviders } = await load("providers/registry.js");
  const { withProviderRequestBudget } = await load("providers/request-budget.js");
  const { runProviderBaseline, formatProviderBenchmarkReport } = await load("eval/provider-benchmark.js");
  const { closeGuardedHttpAgents } = await load("security/guarded-fetch.js");
  const originalError = console.error;
  let measured;
  try {
    // Provider diagnostics may contain URLs, credentials or local paths.
    console.error = () => {};
    measured = await withProviderRequestBudget(maxRequests, () =>
      runProviderBaseline({
        providers: buildProviders(providers),
        queries,
        mode: values.mode,
        repeats,
        maxAttempts: maxRequests,
        delayMs,
      }),
    );
  } finally {
    console.error = originalError;
    await closeGuardedHttpAgents();
  }
  const report = {
    ...measured.result,
    implementation: Object.fromEntries(
      [
        "scripts/benchmark-providers.mjs",
        "build/eval/provider-benchmark.js",
        "build/providers/request-budget.js",
        "build/providers/shared.js",
      ].map((file) => [
        file,
        createHash("sha256")
          .update(readFileSync(join(root, file)))
          .digest("hex"),
      ]),
    ),
    corpus: {
      sha256: createHash("sha256").update(raw).digest("hex"),
      queryCount: queries.length,
      selectedIds: queries.map((_, i) => `q${String(i + 1).padStart(3, "0")}`),
    },
    runtime: { node: process.version, platform: process.platform, architecture: process.arch },
    network: measured.network,
    cost: {
      currency: "USD",
      approvedCap: budget.paid ? Number(values["spend-cap-usd"]) : 0,
      configuredMaxUsdPerHttpRequest: budget.paid ? Number(values["paid-request-usd"]) : 0,
      reservedUpperBound: budget.paidUpperBoundUsd,
      observedRequestCostUpperBound: budget.paid ? measured.network.requests * Number(values["paid-request-usd"]) : 0,
      basis: budget.paid
        ? "operator-supplied conservative ceiling, not an invoice"
        : "no paid API selected; host/network costs excluded",
    },
    scope:
      "Provider-only executor, no result cache, inference, deep fetch or relevance grading. First/repeat use is not cold OS/TLS cache qualification.",
  };
  process.stdout.write(
    `${formatProviderBenchmarkReport(report.summary, { queries: queries.length * repeats, date: report.startedAt.slice(0, 10) })}\n`,
  );
  process.stdout.write(
    `Mode: ${report.mode}; HTTP requests: ${report.network.requests}/${maxRequests}; concurrency: 1; paid request ceiling: USD ${report.cost.observedRequestCostUpperBound}\n`,
  );
  const locales = new Map(report.runs.map((run) => [run.queryId, run.locale]));
  process.stdout.write(
    `Resolved locales: ${[...locales].map(([id, locale]) => `${id}=${locale.language}/${locale.market} (${locale.source})`).join("; ")}\n`,
  );
  process.stdout.write(
    report.sli.resultfulRuns > 0
      ? `Resultful run p95 ms: ${report.sli.resultfulRunP95MsIncludingPacing} including pacing; ${report.sli.resultfulRunP95MsExcludingPacing} excluding measured benchmark pacing\n`
      : "Resultful run latency: not measured (no resultful runs)\n",
  );
  if (values.json) writeFileSync(values.json, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
}

try {
  await main();
} catch {
  process.stderr.write(
    "Provider benchmark failed. Check explicit --live, bounded --max-requests, provider configuration, approved paid cap and a new output path. Raw dumps are unsupported.\n",
  );
  process.exitCode = 1;
}
