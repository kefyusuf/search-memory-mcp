import { join } from "node:path";

export function createMcpFixtureConfig({ clientDir, cacheDir, nodeExecutable, traceEntrypoint, shadowNames }) {
  const definitions = [...new Set(shadowNames)]
    .filter((name) => name !== "qualification")
    .map((name) => [
      name,
      {
        command: nodeExecutable,
        args: ["-e", "process.exit(0)"],
        disabled: true,
      },
    ]);
  definitions.push([
    "qualification",
    {
      command: nodeExecutable,
      args: [traceEntrypoint],
      env: {
        CACHE_DB_PATH: join(clientDir, "client.db"),
        HF_HOME: cacheDir,
        QUALIFICATION_TRACE: join(clientDir, "trace.jsonl"),
        ENABLE_CROSSLINGUAL: "false",
        ENABLE_RERANKER: "false",
        SEARCH_PROVIDERS: "duckduckgo",
      },
    },
  ]);
  return { mcpServers: Object.fromEntries(definitions) };
}
