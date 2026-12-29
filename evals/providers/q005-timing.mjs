import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
const mode = process.argv[2];
assert(["paced", "unpaced", "client", "server", "--live", "live-server"].includes(mode));
const fixture = mode === "client" || mode === "server" ? process.env.DDG_FIXTURE || undefined : undefined;
assert(!fixture || ["disabled", "cold", "stall"].includes(fixture));
const panel = readFileSync(new URL("./wider-repeat-v1.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
const queries = [panel[0], panel[4]];
const names = ["duckduckgo", "marginalia", "bing"];
const baseline = mode === "paced" || mode === "unpaced";
if (baseline || mode === "server") {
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
  if (mode === "server" && process.env.DDG_FIXTURE === "disabled") {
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
      const { result } = await withProviderRequestBudget(6, () => invoke(name, args, ctx));
      tick();
      if (result.structuredContent) result.structuredContent.maxTickGapMs = Math.round(gap);
      return result;
    } finally {
      clearInterval(timer);
    }
  };
  await server.run();
} else {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  assert(process.env.HF_HOME);
  const client = new Client({ name: "q005-measurement", version: "1.0.0" });
  const dir = mkdtempSync(join(tmpdir(), "q005-"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(import.meta.url), mode === "--live" ? "live-server" : "server"],
    env: {
      DDG_FIXTURE: fixture ?? "",
      HF_HOME: resolve(process.env.HF_HOME),
      CACHE_DB_PATH: join(dir, "cache.db"),
      SEARCH_PROVIDERS: names.join(","),
      ENABLE_CROSSLINGUAL: "false",
    },
    stderr: "ignore",
  });
  try {
    await client.connect(transport);
    for (const { query } of mode === "client" && process.env.DDG_FIXTURE ? queries.slice(0, 1) : queries) {
      if (query === panel[4].query) await new Promise((resolve) => setTimeout(resolve, 4000));
      const start = performance.now();
      const response = await client.callTool({
        name: "web_search",
        arguments: { query, strategy: "fallback", max_results: 5 },
      });
      const ms = Math.round(performance.now() - start);
      const data = response.structuredContent;
      assert(!response.isError && data);
      console.log(
        JSON.stringify({
          mode,
          fixture,
          maxTickGapMs: data.maxTickGapMs,
          queryId: query === panel[4].query ? "q005" : "warmup",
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
