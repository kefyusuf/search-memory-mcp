import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { validateLiveBudget } from "../../scripts/provider-benchmark-controls.mjs";
import { observeBudget } from "./observe-budget.mjs";
import { builds, checkStart, corpus, file, id, inspectPanel, order, probeIndex, read } from "./bing-window.mjs";

// Only a serial benchmark process uses observeBudget. Forward the original signal and deadline.
export function observeBing(provider, events, ids) {
  if (provider.name !== "bing") return provider;
  const watched = observeBudget(provider, events);
  return {
    ...provider,
    async execute(...args) {
      const index = events.length;
      try {
        return await watched.execute(...args);
      } finally {
        const observation = events[index];
        observation.queryId = ids.get(args[0]);
        observation.hint = observation.ready ? (args[5] ?? "normal") : "last-source";
      }
    },
  };
}

// Run after the main panel only if Marginalia was never reached. No synthetic history.
export async function diagnostic({
  probe = 4,
  queries,
  providers,
  healthTracker,
  executeProviderSearch,
  resolveBenchmarkLocale,
  sleep = wait,
}) {
  const rows = [];
  const [bing, marginalia] = providers;
  for (const i of [probe, 1]) {
    await sleep(1500);
    const { query, locale } = queries[i];
    const attempts = [];
    const startedAt = new Date().toISOString();
    const clock = performance.now();
    const results = await executeProviderSearch({
      providers:
        i === probe
          ? [marginalia]
          : [
              bing,
              {
                ...marginalia,
                async execute(...args) {
                  await sleep(1500);
                  return marginalia.execute(...args);
                },
              },
            ],
      query,
      locale: resolveBenchmarkLocale(query, locale),
      healthTracker,
      strategy: "fallback",
      onAttempt: ({ provider, status, resultCount, durationMs, phaseTimings, error }) =>
        attempts.push({
          provider,
          status,
          resultCount,
          durationMs,
          phaseTimings,
          ...(error ? { error: /bot-check|challenge page/.test(error) ? "challenge" : "provider-error" } : {}),
        }),
    });
    rows.push({
      queryId: id(i),
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Math.round(performance.now() - clock),
      resultCount: results.length,
      attempts,
    });
    if (!results.length) break;
  }
  return rows;
}

function fingerprint(root) {
  const hash = createHash("sha256");
  const files = readdirSync(root, { recursive: true })
    .filter((f) => f.endsWith(".js"))
    .map((f) => f.replaceAll("\\", "/"))
    .sort();
  for (const name of files)
    hash
      .update(`${name}\0`)
      .update(readFileSync(root + name))
      .update("\0");
  return hash.digest("hex");
}

if (import.meta.main) {
  const [, , live, slot] = process.argv;
  assert(process.argv.length === 4 && live === "--live" && /^[0-7]$/.test(slot), "Expected --live SLOT (0..7)");
  const i = Number(slot);
  const arm = order[i];
  assert.equal(process.version, "v24.22.0");
  assert(!existsSync(file(i)), "Slot already recorded");
  const previous = order.slice(0, i).map((_, j) => read(j));
  for (const r of previous) inspectPanel(r);
  checkStart(previous, Date.now());
  const root = `.cache/347/${arm}/`;
  assert.equal(fingerprint(root), builds[arm].build);
  const input = readFileSync("evals/providers/wider-repeat-v1.jsonl");
  assert.equal(createHash("sha256").update(input).digest("hex"), corpus);
  const queries = input
    .toString("utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const ids = new Map(queries.map((q, j) => [q.query, id(j)]));
  assert.equal(ids.size, 10);
  const names = ["duckduckgo", "marginalia", "bing"];
  for (const maxRequests of [30, 5]) {
    const budget = validateLiveBudget({
      live: true,
      maxRequests,
      concurrency: 1,
      delayMs: 1500,
      providers: names,
      env: process.env,
    });
    assert.equal(budget.paid, false);
  }
  const load = (path) => import(`../../${root}${path}.js`);
  const { buildProviders } = await load("providers/registry");
  const { withProviderRequestBudget } = await load("providers/request-budget");
  const { runProviderBaseline, resolveBenchmarkLocale } = await load("eval/provider-benchmark");
  const { closeGuardedHttpAgents } = await load("security/guarded-fetch");
  const { executeProviderSearch } = await load("search/executor");
  const { ProviderHealthTracker } = await load("providers/health");
  const bing = [],
    extra = [];
  console.error = () => undefined;
  const providers = buildProviders(names).map((p) => observeBing(p, bing, ids));
  assert.deepEqual(
    providers.map((p) => p.name),
    names,
  );
  // Reserve the slot before the first request, even if this process is interrupted.
  writeFileSync(`.cache/347/slot-${i}.lock`, new Date().toISOString(), { flag: "wx" });
  try {
    const { result, network } = await withProviderRequestBudget(30, () =>
      runProviderBaseline({
        providers,
        queries,
        mode: "fallback",
        repeats: 1,
        maxAttempts: 30,
        delayMs: 1500,
      }),
    );
    let check = null;
    if (!result.attempts.some((a) => a.provider === "marginalia")) {
      const measured = await withProviderRequestBudget(5, () =>
        diagnostic({
          probe: probeIndex(i),
          queries,
          providers: buildProviders(["bing", "marginalia"]).map((p) => observeBing(p, extra, ids)),
          healthTracker: new ProviderHealthTracker(),
          executeProviderSearch,
          resolveBenchmarkLocale,
        }),
      );
      check = { runs: measured.result, bing: extra, network: measured.network };
    }
    const { startedAt, finishedAt, mode, concurrency, repeats, delayMs, maxAttempts, runs, attempts } = result;
    const report = {
      slot: i,
      arm,
      ...builds[arm],
      corpus,
      node: process.version,
      startedAt,
      panelFinishedAt: finishedAt,
      finishedAt: new Date().toISOString(),
      mode,
      concurrency,
      repeats,
      delayMs,
      maxAttempts,
      network,
      runs,
      attempts,
      bing,
      diagnostic: check,
    };
    writeFileSync(file(i), `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
    inspectPanel(report);
    console.log(i, arm, startedAt, report.finishedAt, network, result.sli.resultfulRuns, check?.network.requests ?? 0);
  } finally {
    await closeGuardedHttpAgents();
  }
}
