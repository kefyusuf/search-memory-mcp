// Explicit real-client qualification: real handlers/models/providers, bounded public queries only.
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { WebSearchServer } from "../build/index.js";
import { withProviderRequestBudget } from "../build/providers/request-budget.js";
import { withProviderPhaseObserver } from "../build/runtime/provider-timing.js";

const maxRequests = Number(process.env.QUALIFICATION_LIVE_PROVIDER_BUDGET);
assert(
  Number.isSafeInteger(maxRequests) && maxRequests > 0 && maxRequests <= 24,
  "Explicit live budget 1..24 required",
);
assert(process.env.SEARCH_PROVIDERS === "duckduckgo,marginalia,bing", "Only free default providers permitted");
assert(process.env.HF_HOME && process.env.QUALIFICATION_TRACE && process.env.CACHE_DB_PATH, "Isolated paths required");
const panel = readFileSync(new URL("../evals/providers/wider-repeat-v1.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map(JSON.parse);
const allowedQueries = [panel[1].query, panel[8].query];
const server = new WebSearchServer();
const invoke = server.callTool.bind(server);
let remaining = maxRequests;
let searchCalls = 0;
let busy = false;
server.callTool = async (name, args, context) => {
  const refused = () => ({
    isError: true,
    content: [{ type: "text", text: "Outside explicit qualification budget or scope" }],
  });
  if (name === "server_status") return invoke(name, args, context);
  if (
    name !== "web_search" ||
    busy ||
    searchCalls >= 4 ||
    remaining < 1 ||
    !allowedQueries.includes(args?.query) ||
    (args.strategy ?? "fallback") !== "fallback" ||
    args.deep ||
    args.expand_query ||
    args.domain ||
    (args.max_results ?? 5) > 5
  )
    return refused();
  searchCalls++;
  busy = true;
  try {
    const attempts = [];
    const measured = await withProviderRequestBudget(remaining, () =>
      withProviderPhaseObserver(
        (attempt) => attempts.push(attempt),
        () => invoke(name, args, context),
      ),
    );
    remaining -= measured.network.requests;
    appendFileSync(
      process.env.QUALIFICATION_TRACE,
      JSON.stringify({
        at: new Date().toISOString(),
        event: "live-network-budget",
        searchCall: searchCalls,
        remaining,
        network: measured.network,
        providerAttempts: attempts,
      }) + "\n",
    );
    return measured.result;
  } finally {
    busy = false;
  }
};
await server.run();
