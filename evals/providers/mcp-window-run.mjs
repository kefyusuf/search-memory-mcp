// One fixed SDK panel per process. Live transport requires an explicit slot.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { validateLiveBudget } from "../../scripts/provider-benchmark-controls.mjs";
import { allowance, delayMs, metrics, parseInvocation, perProcess } from "./mcp-window.mjs";

const args = process.argv.slice(2);
const mode = ["--recovery", "--pacing"].includes(args.at(-1)) ? args.pop() : undefined;
const recovery = mode === "--recovery";
const pacing = mode === "--pacing";
const study = pacing
  ? await import("./marginalia-pacing.mjs")
  : recovery
    ? await import("./marginalia-recovery.mjs")
    : await import("./mcp-window.mjs");
const { checkStart, inspect, read, receipt, sequence, snapshot, verify } = study;
const { live, fixture, server, slot } = parseInvocation(args, process.env.MCP_WINDOW_CHILD === "1");
const slotArg = String(slot);
const meta = snapshot(slot);
const directory = recovery ? `354/${study.buildDirectory(slot)}` : `${pacing ? "356" : "352"}/${meta.arm}`;
const root = new URL(`../../.cache/${directory}/build/`, import.meta.url);
const queries = sequence(slot);
const providers = ["duckduckgo", "marginalia", "bing"];
const line = (object) => `${JSON.stringify(object)}\n`;

function verifyBuild() {
  assert.equal(process.version, meta.node);
  assert.equal(
    createHash("sha256")
      .update(readFileSync(new URL("../../package-lock.json", import.meta.url)))
      .digest("hex"),
    "e1aecacbdedb62e30d19d7a1e044736c9ec90377dd82bad57a5683752027ed95",
  );
  const js = readdirSync(root, { recursive: true })
    .filter((f) => f.endsWith(".js"))
    .map((f) => f.replaceAll("\\", "/"))
    .sort();
  const hash = createHash("sha256");
  for (const f of js)
    hash
      .update(`${f}\0`)
      .update(readFileSync(new URL(f, root)))
      .update("\0");
  assert.equal(hash.digest("hex"), meta.build);
}

async function launchServer() {
  if (fixture) {
    let intercepted = false;
    registerHooks({
      resolve(specifier, context, next) {
        if (
          specifier === "../security/guarded-fetch.js" &&
          context.parentURL === new URL("providers/shared.js", root).href
        ) {
          intercepted = true;
          const file = recovery ? "./marginalia-recovery-fixture.mjs" : "./q005-fixture.mjs";
          const url = new URL(file, import.meta.url);
          if (recovery && meta.pauseMs) url.searchParams.set("pause", "1");
          return { shortCircuit: true, url: url.href };
        }
        return next(specifier, context);
      },
    });
    await import(new URL("providers/shared.js", root));
    assert(intercepted, "Missing offline fixture");
  }
  const load = (file) => import(new URL(file, root));
  const { WebSearchServer } = await load("index.js");
  const { TransformersEmbeddingProvider } = await load("cache/embedding.js");
  const { withProviderRequestBudget } = await load("providers/request-budget.js");
  const { withProviderPhaseObserver } = await load("runtime/provider-timing.js");
  TransformersEmbeddingProvider.prototype.warmUp = () => undefined;
  TransformersEmbeddingProvider.prototype.getEmbedding = async () => [];
  const app = new WebSearchServer();
  assert.deepEqual(
    app.providers.map((p) => p.name),
    providers,
  );
  const invoke = app.callTool.bind(app);
  let index = 0,
    used = 0,
    trial = false;
  // Observe actual admission. Forward the original arguments and release callback unchanged.
  const readDecision = study.observe?.(app, meta.arm, !!meta.pauseMs);
  if (mode || meta.arm === "after") {
    const tracker = app.healthTracker;
    const acquire = tracker.tryAcquireChallengeTrial.bind(tracker);
    tracker.tryAcquireChallengeTrial = (name) => {
      const release = acquire(name);
      if (release) trial = true;
      return release;
    };
  }
  app.callTool = async (name, input, ctx) => {
    assert(
      name === "web_search" &&
        index < queries.length &&
        input.query === queries[index++].query &&
        input.strategy === "fallback" &&
        input.max_results === 5 &&
        !input.deep &&
        !input.expand_query,
    );
    const cap = allowance(used);
    const attempts = [];
    trial = false;
    const unavailable = { isError: true, content: [{ type: "text", text: "Benchmark call unavailable." }] };
    // Reserve first. An exception cannot accidentally refund unobserved network activity.
    used += cap;
    const { result, network } = cap
      ? await withProviderRequestBudget(cap, () =>
          withProviderPhaseObserver(
            (a) => attempts.push(a),
            async () => {
              try {
                return await invoke(name, input, ctx);
              } catch {
                return unavailable;
              }
            },
          ),
        )
      : { result: unavailable, network: { requests: 0, rejected: 0, failures: 0, peakConcurrency: 0 } };
    used -= cap - network.requests;
    const challenge =
      attempts.some((a) => a.provider === "duckduckgo" && a.status === "error") &&
      app.healthTracker.isChallengeCoolingDown("duckduckgo");
    // MCP error results lack structuredContent. Keep diagnostics separate from product output.
    return {
      ...result,
      _meta: {
        ...result._meta,
        measurement: { attempts, trial, challenge, network, exhausted: !cap, decision: readDecision?.(attempts) },
      },
    };
  };
  await app.run();
}

async function runClient() {
  if (live) {
    const previous = Array.from({ length: slot }, (_, i) => read(i));
    verify(previous);
    checkStart(previous, slot, Date.now());
    const budget = validateLiveBudget({ live, providers, env: {}, delayMs, concurrency: 1, maxRequests: perProcess });
    assert.equal(budget.paid, false);
  }
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const report = { ...meta, startedAt: new Date().toISOString() };
  // Exclusive creation also protects partial observations after an interruption.
  if (live) writeFileSync(receipt(slot), line(report), { flag: "wx" });
  const dir = mkdtempSync(join(tmpdir(), "search-mcp-window-"));
  const client = new Client({ name: "cooldown-window", version: "1.0.0" });
  const rows = [];
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          fileURLToPath(import.meta.url),
          ...(live ? ["--live", slotArg, "server"] : ["priority-server", "1", slotArg]),
          ...(mode ? [mode] : []),
        ],
        env: {
          MCP_WINDOW_CHILD: "1",
          SEARCH_PROVIDERS: providers.join(","),
          CACHE_DB_PATH: join(dir, "cache.db"),
          HF_HOME: dir,
          ENABLE_CROSSLINGUAL: "false",
          DDG_FIXTURE: "",
        },
        stderr: "ignore",
      }),
    );
    for (const { id, query } of queries) {
      if (rows.length) await sleep(rows.length === 8 && meta.pauseMs ? meta.pauseMs : delayMs);
      const startedAt = new Date().toISOString();
      const start = process.hrtime.bigint();
      const response = await client.callTool({
        name: "web_search",
        arguments: { query, strategy: "fallback", max_results: 5 },
      });
      const ms = Number((process.hrtime.bigint() - start) / 1000n) / 1000;
      const data = response.structuredContent;
      const { attempts, trial, challenge, network, exhausted, decision } = response._meta.measurement;
      const items = response.isError ? [] : (data?.results ?? []);
      const source = items[0]?.source ?? null;
      assert((!items.length || providers.includes(source)) && items.every((item) => item.source === source));
      const row = {
        id,
        startedAt,
        ms,
        cache: data?.meta?.cache ?? null,
        count: items.length,
        source,
        ...(!items.length ? { error: exhausted ? "budget" : "tool" } : {}),
        trial,
        challenge,
        ...(mode ? { decision } : {}),
        network,
        attempts,
      };
      rows.push(row);
      if (live) appendFileSync(receipt(slot), line(row));
      console.log(id, ms, items.length, source, trial, network.requests, ...(mode ? [decision] : []));
    }
  } finally {
    try {
      await client.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const footer = { finishedAt: new Date().toISOString() };
  if (live) appendFileSync(receipt(slot), line(footer));
  verifyBuild();
  const checked = inspect(live ? read(slot) : { ...report, rows, ...footer });
  console.log(meta.arm, live ? "live" : "fixture", metrics(checked));
}

verifyBuild();
if (server) await launchServer();
else await runClient();
