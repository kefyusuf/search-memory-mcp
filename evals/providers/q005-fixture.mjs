import { setTimeout as sleep } from "node:timers/promises";
let bing = 0;
const priorityWait = process.argv[2] === "priority-server" ? Number(process.argv[3]) : 0;
export async function guardedHttpFetch(url, init) {
  const u = new URL(url);
  if (u.hostname === "lite.duckduckgo.com" && process.env.DDG_FIXTURE) {
    if (process.env.DDG_FIXTURE === "stall") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4695);
    await sleep(10000, undefined, { signal: init.signal });
    throw Error("DDG timer missing");
  }
  if (u.hostname === "lite.duckduckgo.com")
    return new Response('<form id="challenge-form" action="//duckduckgo.com/anomaly.js"></form>');
  if (u.hostname === "www.bing.com") {
    if (priorityWait) await sleep(200, undefined, { signal: init.signal });
    if (++bing === 1 || priorityWait)
      return new Response(
        '<ol id="b_results"><li class="b_algo"><h2><a href="https://example.org/">warmup</a></h2></li></ol>',
      );
    await sleep(115, undefined, { signal: init.signal });
    return new Response('<ol id="b_results"><li class="b_no">There are no results.</li></ol>');
  }
  if (u.hostname !== "marginalia-search.com") throw Error("Unexpected provider");
  await sleep(priorityWait ? 250 : 490, undefined, { signal: init.signal });
  if (u.pathname === "/search")
    return new Response(
      `<title>Wait A Moment</title><main><span id="countdown" data-tr="${priorityWait || 1}"></span><noscript><a href="/continue">continue</a></noscript></main>`,
    );
  if (u.pathname !== "/continue") throw Error("Unexpected path");
  return new Response(
    '<main><div class="border"><h2><a href="https://example.org/">Evaluation benchmarks</a></h2><p class="mt-2">Synthetic fixture</p></div></main>',
  );
}
