// Only loaded by the SDK dry run. No network access, real process clocks.
import { panel } from "./mcp-window.mjs";

const idByQuery = new Map(panel.map((q) => [q.query, q.id]));
const paused = new URL(import.meta.url).searchParams.has("pause");
const wait = (path) =>
  new Response(
    `<title>Wait A Moment</title><main><span id="countdown" data-tr="1"></span><noscript><a href="${path}">continue</a></noscript></main>`,
  );
export async function guardedHttpFetch(url) {
  const u = new URL(url);
  if (u.hostname === "lite.duckduckgo.com")
    return new Response('<form id="challenge-form" action="/anomaly.js"></form>');
  if (u.hostname === "www.bing.com")
    return new Response(
      '<ol id="b_results"><li class="b_algo"><h2><a href="https://example.org/">Public fixture</a></h2></li></ol>',
    );
  if (u.hostname !== "marginalia-search.com") throw Error("Unexpected provider");
  if (paused && u.pathname === "/challenge") return wait("/challenge");
  if (u.pathname === "/continue")
    return new Response(
      '<main>No search results found. Try different search terms, or spelling variations.<h1 class="sr-only">Results</h1></main>',
    );
  const id = idByQuery.get(u.searchParams.get("query"));
  if (!id) throw Error("Unexpected query");
  if (paused && id === "q006") return wait("/challenge");
  if (["q002", "q006", "q008"].includes(id)) return wait("/continue");
  if (!paused && (id === "q009" || id === "q014"))
    return new Response(null, { status: 429, headers: { "Retry-After": "10" } });
  return new Response('<main><h2><a href="https://independent.example/">Independent fixture</a></h2></main>');
}
