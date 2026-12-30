import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
const mode = process.argv[2];
const priority = mode === "priority" || mode === "priority-server";
const cooldownPanel = process.argv.at(-1) === "--cooldown-panel";
if (cooldownPanel) assert(priority || mode === "--live" || mode === "live-server");
const disableEmbeddings = priority || cooldownPanel;
assert(priority || ["paced", "unpaced", "client", "server", "--live", "live-server"].includes(mode));
if (priority) assert(["1", "2"].includes(process.argv[3]), "Expected a one- or two-second fixture wait");
const fixture = mode === "client" || mode === "server" ? process.env.DDG_FIXTURE || undefined : undefined;
assert(!fixture || ["disabled", "cold", "stall"].includes(fixture));
const panel = readFileSync(new URL("./wider-repeat-v1.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
// Cap the client panel at six public queries, with six transport admissions per call.
const queries = cooldownPanel ? panel.slice(0, 6) : [panel[0], panel[4]];
const names = ["duckduckgo", "marginalia", "bing"];
const baseline = mode === "paced" || mode === "unpaced";
if (baseline || mode === "server" || mode === "priority-server") {
  // Restrict replacement to the provider transport in this offline fixture process.
  let intercepted = false;
  registerHooks({
    resolve(specifier, context, next) {
      if (
        specifier === "../security/guarded-fetch.js" &&
        context.parentURL === new URL("../../build/providers/shared.js", import.meta.url).href
      ) {
        intercepted = true;
        return { shortCircuit: true, url: new URL("./q005-fixture.mjs", import.meta.url).href };
      }
      return next(specifier, context);
    },
  });
  await import("../../build/providers/shared.js");
  assert(intercepted, "Offline transport was not installed");
}
if (baseline) {
  const { buildProviders } = await import("../../build/providers/registry.js");
  const { runProviderBaseline } = await import("../../build/eval/provider-benchmark.js");
  const r = await runProviderBaseline({
    providers: buildProviders(names),
    queries,
    mode: "fallback",
    repeats: 1,
    delayMs: mode === "paced" ? 1500 : 0,
    maxAttempts: 10,
  });
  const row = r.runs[1];
  assert.equal(row.resultCount, 1);
  console.log(
    JSON.stringify({
      ms: row.durationMs,
      pacing: row.pacingMs,
      attempts: r.attempts
        .filter((a) => a.queryId === row.queryId)
        .map((a) => [a.provider, a.status, a.durationMs, a.phaseTimings?.waitMs]),
    }),
  );
} else if (mode.endsWith("server")) {
  const { WebSearchServer } = await import("../../build/index.js");
  const { withProviderRequestBudget } = await import("../../build/providers/request-budget.js");
  if (disableEmbeddings || (mode === "server" && process.env.DDG_FIXTURE === "disabled")) {
    const { TransformersEmbeddingProvider } = await import("../../build/cache/embedding.js");
    TransformersEmbeddingProvider.prototype.warmUp = () => undefined;
    TransformersEmbeddingProvider.prototype.getEmbedding = async () => [];
  }
  const server = new WebSearchServer();
  const invoke = server.callTool.bind(server);
  let index = 0;
  server.callTool = async (name, args, ctx) => {
    assert(
      name === "web_search" &&
        args.query === queries[index++]?.query &&
        args.strategy === "fallback" &&
        !args.deep &&
        !args.expand_query,
    );
    let last = performance.now();
    let gap = 0;
    const tick = () => {
      const now = performance.now();
      gap = Math.max(gap, now - last);
      last = now;
    };
    const timer = setInterval(tick, 10);
    try {
      const { result, network } = await withProviderRequestBudget(6, () => invoke(name, args, ctx));
      tick();
      if (result.structuredContent) result.structuredContent.maxTickGapMs = Math.round(gap);
      if (cooldownPanel && result.structuredContent) result.structuredContent.benchmarkNetwork = network;
      return result;
    } finally {
      clearInterval(timer);
    }
  };
  await server.run();
} else {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  assert(disableEmbeddings || process.env.HF_HOME);
  const client = new Client({ name: "q005-measurement", version: "1.0.0" });
  const dir = mkdtempSync(join(tmpdir(), "q005-"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      fileURLToPath(import.meta.url),
      ...(priority ? ["priority-server", process.argv[3]] : [mode === "--live" ? "live-server" : "server"]),
      ...(cooldownPanel ? ["--cooldown-panel"] : []),
    ],
    env: {
      DDG_FIXTURE: fixture ?? "",
      HF_HOME: disableEmbeddings ? dir : resolve(process.env.HF_HOME),
      CACHE_DB_PATH: join(dir, "cache.db"),
      SEARCH_PROVIDERS: names.join(","),
      ENABLE_CROSSLINGUAL: "false",
    },
    stderr: "ignore",
  });
  try {
    await client.connect(transport);
    const inputs = mode === "client" && process.env.DDG_FIXTURE ? queries.slice(0, 1) : queries;
    for (const [index, { query }] of inputs.entries()) {
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, disableEmbeddings ? 5200 : 4000));
      const queryId = cooldownPanel ? `q${String(index + 1).padStart(3, "0")}` : index ? "q005" : "warmup";
      const startedAt = new Date().toISOString();
      const start = performance.now();
      const response = await client.callTool({
        name: "web_search",
        arguments: { query, strategy: "fallback", max_results: 5 },
      });
      const ms = Math.round(performance.now() - start);
      const data = response.structuredContent;
      if (cooldownPanel && !priority && (response.isError || !data)) {
        console.log(JSON.stringify({ mode, queryId, startedAt, ms, count: 0, error: "client-error" }));
        continue;
      }
      assert(!response.isError && data);
      if (priority && (!cooldownPanel || index < 2)) {
        assert.equal(data.meta?.cache, "miss");
        assert.equal(data.results?.length, 1);
        const path = data.providerAttempts.map((a) => [a.provider, a.status]);
        if (query === panel[0].query)
          assert.deepEqual(path, [
            ["duckduckgo", "error"],
            ["bing", "ok"],
          ]);
        else if (process.argv[3] === "1") {
          assert.deepEqual(path, [
            ["duckduckgo", "backoff"],
            ["marginalia", "ok"],
          ]);
          assert.equal(data.providerAttempts[1].phaseTimings.transportAttempts, 2);
        } else {
          assert.deepEqual(path, [
            ["duckduckgo", "backoff"],
            ["marginalia", "deferred"],
            ["bing", "ok"],
          ]);
          assert.equal(data.providerAttempts[1].phaseTimings.transportAttempts, 1);
        }
      }
      console.log(
        JSON.stringify({
          mode,
          ...(priority ? { requestedWaitSeconds: Number(process.argv[3]) } : {}),
          ...(cooldownPanel
            ? {
                startedAt,
                network: data.benchmarkNetwork,
                challenges: data.providerAttempts
                  ?.filter((a) => /returned a challenge page$|marginalia served a bot-check page$/.test(a.error ?? ""))
                  .map((a) => a.provider),
                requestedWaitMs: data.providerAttempts?.map((a) => a.requestedWaitMs),
              }
            : {}),
          fixture,
          maxTickGapMs: data.maxTickGapMs,
          queryId,
          ms,
          cache: data.meta?.cache,
          count: data.results?.length,
          attempts: data.providerAttempts?.map((a) => [a.provider, a.status, a.durationMs, a.phaseTimings?.waitMs]),
          phases: data.providerAttempts?.map((a) => a.phaseTimings),
        }),
      );
    }
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
