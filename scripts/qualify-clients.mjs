#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { ListToolsResultSchema, SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";

assert.equal(process.argv.length, 2, "Usage: node scripts/qualify-clients.mjs");
const matrix = JSON.parse(readFileSync(new URL("../evals/standalone/clients.v1.json", import.meta.url), "utf8"));
const sdkPackage = JSON.parse(
  readFileSync(new URL("../node_modules/@modelcontextprotocol/sdk/package.json", import.meta.url), "utf8"),
);
const entry = fileURLToPath(new URL("../build/cli.js", import.meta.url));
const preload = new URL("./qualification-offline.mjs", import.meta.url).href;
const results = [];
for (const version of [...matrix.protocolVersions, "unsupported-qualification-version"]) {
  results.push(await qualify(version));
}
console.log(
  JSON.stringify(
    {
      reportVersion: 1,
      matrixVersion: matrix.version,
      runtime: { node: process.version, platform: process.platform, arch: process.arch },
      automatedClient: matrix.automatedClient,
      sdkVersion: sdkPackage.version,
      results,
      targetClients: matrix.targetClients,
      cancellation:
        "unknown-request notification tolerated; in-flight cancellation covered by existing unit tests, not qualified here",
    },
    null,
    2,
  ),
);

async function qualify(requestedVersion) {
  const dir = mkdtempSync(join(tmpdir(), "search-memory-client-qualification-"));
  const child = spawn(process.execPath, ["--import", preload, entry], {
    cwd: dir,
    env: {
      ...process.env,
      CACHE_DB_PATH: ":memory:",
      HF_HOME: join(dir, "models"),
      ENABLE_CROSSLINGUAL: "false",
      ENABLE_RERANKER: "false",
      SEARCH_PROVIDERS: "duckduckgo",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map();
  let id = 0;
  let failure;
  let lineCount = 0;
  let stderrBytes = 0;
  let exited = false;
  let exitResult;
  const exit = new Promise((resolve) => {
    child.once("close", (code, signal) => {
      exited = true;
      exitResult = { code, signal };
      resolve(exitResult);
    });
  });
  child.on("error", (error) => fail(error));
  child.stdin.on("error", (error) => fail(error));
  child.stderr.on("data", (chunk) => {
    stderrBytes += chunk.length;
  });
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    try {
      assert(line.trim().length > 0, "Blank stdout line");
      const message = JSON.parse(line);
      assert.equal(message.jsonrpc, "2.0");
      assert(message.method || message.result !== undefined || message.error !== undefined);
      lineCount++;
      const waiter = pending.get(message.id);
      if (waiter) {
        pending.delete(message.id);
        waiter.resolve(message);
      }
    } catch (error) {
      fail(error);
    }
  });
  child.on("exit", () => fail(new Error("Server exited before pending response")));
  try {
    const init = await request("initialize", {
      protocolVersion: requestedVersion,
      capabilities: {},
      clientInfo: matrix.automatedClient,
    });
    assert(!init.error);
    const negotiatedVersion = init.result.protocolVersion;
    assert(SUPPORTED_PROTOCOL_VERSIONS.includes(negotiatedVersion));
    if (matrix.protocolVersions.includes(requestedVersion)) assert.equal(negotiatedVersion, requestedVersion);
    notify("notifications/initialized", {});
    const discovery = await request("tools/list", {});
    const tools = ListToolsResultSchema.parse(discovery.result).tools;
    assert(tools.length > 0);
    assert.equal(new Set(tools.map((tool) => tool.name)).size, tools.length);
    for (const tool of tools) assert.equal(tool.inputSchema.type, "object");
    const invalid = await request("tools/call", { name: "web_search", arguments: { query: "" } });
    assert.equal(invalid.error?.code, -32602);
    notify("notifications/cancelled", { requestId: "unknown-qualification-request", reason: "qualification" });
    const ping = await request("ping", {});
    assert(!ping.error);
    const status = await request("tools/call", { name: "server_status", arguments: {} });
    assert(!status.error && !status.result?.isError);
    const parsed = JSON.parse(status.result.content[0].text);
    assert(Array.isArray(parsed.providers));
    child.stdin.end();
    const eofExit = await Promise.race([exit.then(() => true), delay(1500).then(() => false)]);
    let shutdown = "eof";
    if (!eofExit) {
      shutdown = "sigterm-after-eof";
      child.kill("SIGTERM");
    }
    if (!(await Promise.race([exit.then(() => true), delay(3000).then(() => false)]))) {
      shutdown = "sigkill-after-sigterm";
      child.kill("SIGKILL");
      await exit;
    }
    if (failure) throw failure;
    assert(lineCount >= 5);
    if (shutdown === "eof") assert.equal(exitResult.code, 0, "Server failed after EOF");
    return {
      requestedVersion,
      negotiatedVersion,
      toolCount: tools.length,
      initialize: "pass",
      discoveryAndSchemas: "pass",
      invalidArguments: "pass",
      unknownCancellationAndPing: "pass",
      stdoutJsonRpc: "pass",
      stdoutMessages: lineCount,
      stderrBytes,
      shutdown,
      exit: exitResult,
    };
  } finally {
    if (!exited) {
      child.kill("SIGKILL");
      await exit;
    }
    lines.close();
    rmSync(dir, { recursive: true, force: true });
  }

  function fail(error) {
    // Process exit after the last response is expected during shutdown.
    if (pending.size || !/Server exited/.test(error.message)) failure ??= error;
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  }
  function notify(method, params) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }
  function request(method, params) {
    if (failure) return Promise.reject(failure);
    const requestId = ++id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error(`Timed out: ${method}`));
      }, 15000);
      pending.set(requestId, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params })}\n`);
    });
  }
}
