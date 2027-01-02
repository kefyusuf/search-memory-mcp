// Run with a trusted local build directory. This script has no live mode.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { panel, setup, tallies } from "./fallback-pressure-transport.mjs";
const [buildPath, mode, ...cases] = process.argv.slice(2);
assert(buildPath, "Expected a local build directory");
const build = pathToFileURL(`${resolve(buildPath)}/`);
const providers = ["duckduckgo", "marginalia", "bing"];
// In sequence mode the worker learns the signal from real calls and a fresh
// tracker. Keep the gaps outside the measured SDK calls.
const profiles = (id) => (id === "sequence" ? ["stalled", "repeated", "healthy"] : [id]);
const queryFor = (id) => `controlled search example ${id}`;
if (mode === "server") {
  assert.equal(process.env.FALLBACK_PRESSURE_WORKER, "1");
  const ids = profiles(cases[0]);
  const profile = ids.length === 1 ? panel[ids[0]] : {};
  setup(ids[0]);
  let captured = false;
  registerHooks({
    resolve(name, ctx, next) {
      if (name === "undici" && ctx.parentURL === new URL("security/guarded-fetch.js", build).href) {
        captured = true;
        return { shortCircuit: true, url: new URL("./fallback-pressure-transport.mjs", import.meta.url).href };
      }
      return next(name, ctx);
    },
  });
  const load = (path) => import(new URL(path, build));
  await load("security/guarded-fetch.js");
  assert(captured);
  const { WebSearchServer } = await load("index.js");
  const { TransformersEmbeddingProvider } = await load("cache/embedding.js");
  const { withProviderPhaseObserver } = await load("runtime/provider-timing.js");
  const { ProviderHealthTracker } = await load("providers/health.js");
  const { withProviderRequestBudget } = await load("providers/request-budget.js");
  TransformersEmbeddingProvider.prototype.getEmbedding = async () => [];
  TransformersEmbeddingProvider.prototype.warmUp = () => undefined;
  const app = new WebSearchServer();
  assert.deepEqual(
    app.providers.map((p) => p.name),
    providers,
  );
  // Only the initial health state is simulated. The entire timed call uses
  // native timers, including validation, headers, body and parsing.
  let offset = 0;
  const tracker = new ProviderHealthTracker({ now: () => performance.now() + offset, random: () => 0.5 });
  if (profile.prior) for (const name of providers) tracker.record(name, false);
  if (profile.due || profile.cooldown) {
    for (let i = 0; i < 5; i++) tracker.record("duckduckgo", false);
    tracker.recordChallenge("marginalia");
    if (profile.due) offset = 125000;
  }
  app.healthTracker = tracker;
  const invoke = app.callTool.bind(app);
  let position = 0;
  app.callTool = async (name, input, ctx) => {
    const id = ids[position++];
    assert.equal(name, "web_search");
    assert.equal(input.query, queryFor(id));
    setup(id);
    const attempts = [];
    const { result, network } = await withProviderRequestBudget(4, () =>
      withProviderPhaseObserver(
        (attempt) => attempts.push(attempt),
        () => invoke(name, input, ctx),
      ),
    );
    return { ...result, _meta: { ...result._meta, fixture: { network, attempts, tallies } } };
  };
  await app.run();
} else {
  for (const group of mode ? [mode, ...cases] : Object.keys(panel)) {
    const ids = profiles(group);
    for (const id of ids) assert(Object.hasOwn(panel, id));
    const client = new Client({ name: "fallback-pressure", version: "1.0.0" });
    const dir = mkdtempSync(join(tmpdir(), "smmcp-358-"));
    try {
      const start = performance.now();
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(import.meta.url), fileURLToPath(build), "server", group],
        stderr: "pipe",
        env: {
          FALLBACK_PRESSURE_WORKER: "1",
          SEARCH_PROVIDERS: providers.join(","),
          CACHE_DB_PATH: join(dir, "cache.db"),
          ENABLE_CROSSLINGUAL: "false",
          HF_HOME: dir,
        },
      });
      let errors = "";
      transport.stderr?.on("data", (chunk) => {
        errors = (errors + chunk).slice(-1200);
      });
      try {
        await client.connect(transport);
        const setupMs = Math.round(performance.now() - start);
        for (const [i, id] of ids.entries()) {
          if (i) await pause(5200);
          const at = performance.now();
          const result = await client.callTool({
            name: "web_search",
            arguments: { query: queryFor(id), strategy: "fallback", max_results: 5 },
          });
          const ms = performance.now() - at;
          const { network, attempts, tallies: counts } = result._meta.fixture;
          assert.equal(network.peakConcurrency, 1);
          assert.equal(network.rejected, 0);
          assert.equal(counts.dnsPairs, counts.v6);
          assert(counts.dnsPairs > 0 && counts.dispatches > 0 && counts.dispatches <= network.requests);
          assert.equal(
            network.requests,
            attempts.reduce((n, a) => n + (a.phaseTimings?.transportAttempts ?? 0), 0),
          );
          const hits = result.structuredContent?.results?.length ?? 0;
          const source = result.structuredContent?.results?.[0]?.source ?? "none";
          if (hits) {
            assert.equal(result.structuredContent.meta.cache, "miss");
            assert.equal(source, attempts.at(-1).provider);
          } else assert.equal(result.isError, true);
          const row = {
            id,
            setupMs: i === 0 ? setupMs : 0,
            ms,
            strict: hits > 0 && ms < 5000,
            hits,
            source,
            network,
            counts,
            attempts,
          };
          console.log(JSON.stringify(row));
        }
      } catch (e) {
        console.error(errors);
        throw e;
      }
    } finally {
      await client.close();
      // Windows can keep the worker’s SQLite files locked briefly after close.
      rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
  }
}
