#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, statSync, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createMcpFixtureConfig } from "./client-fixture-config.mjs";

const args = process.argv.slice(2);
assert(
  args.length === 4 && args[0] === "--directory" && args[2] === "--cache-dir",
  "Usage: prepare-client-qualification.mjs --directory <new-directory> --cache-dir <qualified-model-cache>",
);
const root = resolve(args[1]);
const cache = resolve(args[3]);
assert(statSync(cache).isDirectory(), "Qualified cache directory must exist");
const globalMcp = join(homedir(), ".cursor", "mcp.json");
// Read names only; never copy commands, headers, environment or credentials.
const shadowNames = existsSync(globalMcp)
  ? Object.keys(JSON.parse(readFileSync(globalMcp, "utf8")).mcpServers ?? {})
  : [];
// Exclusive creation prevents replacing any existing test/application config.
mkdirSync(root);
const clients = ["claude-code", "cursor", "cursor-cli", "cursor-cancel"];
for (const client of clients) {
  const dir = join(root, client);
  mkdirSync(dir);
  const fixture = createMcpFixtureConfig({
    clientDir: dir,
    cacheDir: cache,
    nodeExecutable: process.execPath,
    traceEntrypoint: fileURLToPath(
      new URL(client === "cursor-cancel" ? "./qualification-delay.mjs" : "./trace-stdio.mjs", import.meta.url),
    ),
    shadowNames: client.startsWith("cursor") ? shadowNames : [],
  });
  if (client === "cursor-cancel") fixture.mcpServers.qualification.env.QUALIFICATION_RESPONSE_DELAY_MS = "60000";
  const config = JSON.stringify(fixture, null, 2);
  if (client.startsWith("cursor")) {
    mkdirSync(join(dir, ".cursor"));
    writeFileSync(join(dir, ".cursor", "mcp.json"), config);
  } else writeFileSync(join(dir, "mcp.json"), config);
  if (client === "cursor-cli" || client === "cursor-cancel") {
    mkdirSync(join(dir, ".isolated-cli"));
    writeFileSync(
      join(dir, ".isolated-cli", "cli-config.json"),
      JSON.stringify(
        {
          version: 1,
          permissions: {
            allow: (client === "cursor-cancel"
              ? ["server_status"]
              : ["server_status", "remember", "recall", "forget"]
            ).map((tool) => `Mcp(qualification:${tool})`),
            deny: ["Shell(*)", "Read(**)", "Write(**)", "WebFetch(*)"],
          },
        },
        null,
        2,
      ),
    );
  }
  writeFileSync(join(dir, ".gitignore"), ".isolated-cli/\n*.db*\ntrace.jsonl\n");
  writeFileSync(
    join(dir, "README.md"),
    "# Isolated MCP qualification\n\nOnly synthetic test data belongs here. See evals/standalone/README.md in the source checkout for test steps.\n",
  );
}
console.log(JSON.stringify({ directory: root, clients, status: "prepared-not-tested" }));
