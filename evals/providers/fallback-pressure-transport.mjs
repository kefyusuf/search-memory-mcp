import assert from "node:assert/strict";
import { promises as dns } from "node:dns";
import { setTimeout as pause } from "node:timers/promises";
// Substituted only for the guarded transport's undici import in the offline worker.
export { Agent } from "undici";

const ddg = "lite.duckduckgo.com",
  bing = "www.bing.com",
  peer = "marginalia-search.com";
const bingHit = '<ol id="b_results"><li class="b_algo"><h2><a href="https://example.org/">Fixture</a></h2></li></ol>';
const peerHit =
  '<main><div class="border"><h2><a href="https://independent.example/">Fixture</a></h2><p class="mt-2">Text</p></div></main>';
const peerEmpty =
  '<main>No search results found. Try different search terms, or spelling variations.<h1 class="sr-only">Results</h1></main>';
export const panel = {
  cold: { bingDns: 1192 },
  repeated: { prior: true, peerMs: 750 },
  shortDns: { prior: true, peerDns: 400, peerMs: 750 },
  healthy: { bingMs: 100 },
  late: { bingMs: 3250, peerDns: 400 },
  body: { prior: true, peerDns: 400, bingMs: 2700, body: 500 },
  denied: { prior: true, peerDns: 400, mixed: true, bingMs: 3250 },
  stalled: { prior: true, peerDns: 3000 },
  empty: { prior: true, peerDns: 400, bingMs: 3250, empty: true },
  ready: { due: true, peerDns: 30 },
  slowProbe: { due: true, peerDns: 30, peerMs: 2200 },
  sole: { cooldown: true },
  pairedEmpty: { prior: true, bingMs: 3250, empty: true },
  pairedBody: { prior: true, bingMs: 2900, body: 300 },
  overlap: { peerDns: 1600 },
  boundedProbe: { due: true, peerDns: 30, peerMs: 2200, bingMs: 3600 },
};
let scenario;
export const tallies = { dnsPairs: 0, v6: 0, dispatches: 0 };
// Install only in the offline worker. Each call has its own DNS and HTTP counts.
export function setup(id) {
  assert(Object.hasOwn(panel, id));
  tallies.dnsPairs = tallies.v6 = tallies.dispatches = 0;
  const current = { bingDns: 50, peerDns: 1200, bingMs: 6353, peerMs: 100, ...panel[id] };
  scenario = current;
  dns.resolve4 = async (host) => {
    assert([bing, peer, ddg].includes(host));
    tallies.dnsPairs++;
    await pause(host === ddg ? 1200 : host === bing ? current.bingDns : current.peerDns);
    return host === peer && current.mixed ? ["93.184.216.34", "127.0.0.1"] : ["93.184.216.34"];
  };
  dns.resolve6 = async () => {
    tallies.v6++;
    return [];
  };
}
export async function fetch(url, { signal, redirect, dispatcher }) {
  const host = new URL(url).hostname;
  assert([bing, peer].includes(host));
  assert.equal(redirect, "manual");
  assert.ok(dispatcher);
  tallies.dispatches++;
  await pause(host === bing ? scenario.bingMs : scenario.peerMs, undefined, { signal });
  if (host === bing && scenario.body) {
    return new Response(
      new ReadableStream({
        async start(controller) {
          try {
            await pause(scenario.body, undefined, { signal });
            controller.enqueue(new TextEncoder().encode(bingHit));
            controller.close();
          } catch (error) {
            controller.error(error);
          }
        },
      }),
    );
  }
  return new Response(host === bing ? bingHit : scenario.empty ? peerEmpty : peerHit);
}
