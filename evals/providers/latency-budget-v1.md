# Marginalia deadline and deferred recovery — issue #280

## Policy and tradeoffs

Marginalia now has one **2,500 ms** budget covering initial transport, response body, an optional server-requested wait, continuation transport and parsing. The deadline aborts in-flight fetch/body/wait work. Synchronous DOM parsing cannot be preempted by a JavaScript timer; elapsed time is checked before returning results. This is a cooperative deadline, not a hard real-time guarantee. A wait that cannot fit is abandoned; the client never shortens the requested wait to send a continuation early. The provider reports a fixed budget error and normal fallback proceeds. Client cancellation remains cancellation and does not penalize provider health.

This deliberately trades some slow Marginalia results for the next configured provider. Marginalia-only and aggregate configurations also receive the deadline, so slow independent-index results can be lost even when another index returns results. A timeout is reported as an error, never relabeled empty or successful. Existing health accounting can open Marginalia's circuit after repeated failures.

Fallback preserves configured order within two groups: providers outside half-open recovery first, then half-open probes. Open providers still report a local backoff skip; closed providers keep their order. A provider whose cooldown has expired therefore does not delay a healthy result solely to probe recovery. If alternatives are empty or fail (including domain-filter rejection), the deferred probe is still tried under the existing single-probe admission rule. Aggregate participation is unchanged. Successful alternatives may defer recovery indefinitely; this introduces no background traffic or extra request. No preference override applies to closed providers, and no block/cooldown is bypassed.

## Prespecified live comparison

Use the unchanged [wider-repeat-v1 panel](wider-repeat-v1.jsonl), ten queries, three repeats, one process/shared tracker, default configured providers `duckduckgo,marginalia,bing`, concurrency one, 1,500 ms pacing, maximum 100 actual HTTP requests, and no paid API. Run once after offline verification, with no project checks running concurrently. Retain every observation, including errors and slow runs. Compare resultfulness, strict resultful-and-under-5,000-ms counts, full/excluding-pacing p95, provider attempts and actual network usage to [the prior snapshot](wider-repeat-v1.md). Upstream conditions differ between snapshots; changes cannot all be causally attributed to code.

The prior snapshot is 30/30 resultful, 20/30 under five seconds including pacing, full p95 7,787 ms and maximum 9,638 ms. This change targets two measured tails; it does not remove the 3 seconds of intentional pacing when an empty Marginalia response requires Bing, and it does not promise a five-second SLA.
