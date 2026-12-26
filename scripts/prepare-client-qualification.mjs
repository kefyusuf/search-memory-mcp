#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
assert(
  args.length === 4 && args[0] === "--directory" && args[2] === "--cache-dir",
  "Usage: prepare-client-qualification.mjs --directory <new-directory> --cache-dir <qualified-model-cache>",
);
const root = resolve(args[1]);
const cache = resolve(args[3]);
assert(statSync(cache).isDirectory(), "Qualified cache directory must exist");
// Exclusive creation prevents replacing any existing test/application config.
mkdirSync(root);
for (const client of ["claude-code", "cursor", "cursor-cli"]) {
  const dir = join(root, client);
  mkdirSync(dir);
  const server = {
    command: process.execPath,
    args: [fileURLToPath(new URL("./trace-stdio.mjs", import.meta.url))],
    env: {
      CACHE_DB_PATH: join(dir, "client.db"),
      HF_HOME: cache,
      QUALIFICATION_TRACE: join(dir, "trace.jsonl"),
      ENABLE_CROSSLINGUAL: "false",
      ENABLE_RERANKER: "false",
      SEARCH_PROVIDERS: "duckduckgo",
    },
  };
  const config = JSON.stringify({ mcpServers: { qualification: server } }, null, 2);
  if (client.startsWith("cursor")) {
    mkdirSync(join(dir, ".cursor"));
    writeFileSync(join(dir, ".cursor", "mcp.json"), config);
  } else writeFileSync(join(dir, "mcp.json"), config);
  writeFileSync(
    join(dir, "README.md"),
    "# Isolated MCP qualification\n\nOnly synthetic test data belongs here. See evals/standalone/README.md in the source checkout for test steps.\n",
  );
}
console.log(
  JSON.stringify({ directory: root, clients: ["claude-code", "cursor", "cursor-cli"], status: "prepared-not-tested" }),
);
