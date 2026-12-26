import assert from "node:assert/strict";
import test from "node:test";
import { createMcpFixtureConfig } from "./client-fixture-config.mjs";

test("disabled overrides remain valid command-based MCP definitions", () => {
  const config = createMcpFixtureConfig({
    clientDir: "fixture",
    cacheDir: "cache",
    nodeExecutable: "node",
    traceEntrypoint: "trace.mjs",
    shadowNames: ["browse", "other"],
  });
  for (const server of Object.values(config.mcpServers)) assert.equal(typeof server.command, "string");
  assert.equal(config.mcpServers.browse.disabled, true);
  assert.deepEqual(config.mcpServers.browse.args, ["-e", "process.exit(0)"]);
  assert.equal(config.mcpServers.other.env, undefined);
});
test("a global name cannot replace the actual qualification target", () => {
  const config = createMcpFixtureConfig({
    clientDir: "fixture",
    cacheDir: "cache",
    nodeExecutable: "node",
    traceEntrypoint: "trace.mjs",
    shadowNames: ["qualification", "__proto__"],
  });
  assert.deepEqual(config.mcpServers.qualification.args, ["trace.mjs"]);
  assert.equal(Object.hasOwn(config.mcpServers, "__proto__"), true);
  assert.equal(config.mcpServers.qualification.disabled, undefined);
});
test("separate applications get separate databases and wire receipts", () => {
  const options = { cacheDir: "cache", nodeExecutable: "node", traceEntrypoint: "trace.mjs", shadowNames: [] };
  const a = createMcpFixtureConfig({ ...options, clientDir: "one" }).mcpServers.qualification;
  const b = createMcpFixtureConfig({ ...options, clientDir: "two" }).mcpServers.qualification;
  assert.notEqual(a.env.CACHE_DB_PATH, b.env.CACHE_DB_PATH);
  assert.notEqual(a.env.QUALIFICATION_TRACE, b.env.QUALIFICATION_TRACE);
  assert.equal(a.env.HF_HOME, b.env.HF_HOME);
});
