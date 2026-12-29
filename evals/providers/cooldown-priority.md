# Marginalia priority during a DDG challenge cooldown (#350)

[user] Reduce dependence on Bing during DuckDuckGo (DDG) cooldown while keeping resultful fallback searches below five seconds.

## Policy

[agent] The search that detects a DDG challenge keeps the existing Bing preference. After five seconds of confirmed cooldown, an eligible fallback can give Marginalia the first opportunity. One health tracker admits one initial trial at a time and spaces starts by at least ten seconds. A new challenge period has its own grace period. No prior Marginalia hit is needed.

Both peers must have closed circuits. Marginalia must support wait handoff and have no exact cached empty, with healthy Bing next. Admission requires at least 3000 ms left on the monotonic target, covering a 900 ms first page, the normal 2000 ms Bing floor and 100 ms for completion. These settings protect the immediate follow-up seen in [#318](challenge-headroom-v1.md) and allow direct answers like the 436 ms response in [#347](bing-window.md). They are tuning choices for this experiment.

- A usable direct hit avoids Bing. An empty, filtered or failed response lets Bing run. A local trial timeout clears recent-success evidence without opening the provider circuit or caching an empty. A genuine block or rate limit still updates provider health.
- A valid wait page yields to Bing immediately. If needed, the one-shot continuation still observes the requested delay and the remainder of the original 2500 ms Marginalia budget. Handing off does not start a parallel request.
- The last available source keeps its usual allowance. A slow Bing can still exceed five seconds. A cancelled first page is never fetched a second time, so if Bing also fails a slower Marginalia hit may be lost. A successful provider response counts parsed items only. This does not evaluate their relevance.

## Controlled comparison

Run `npm test -- cooldown-priority marginalia-dns` with the locked dependencies. The tests exercise the real provider parsers and routing with simulated time and network responses. The control suppresses only the trial admission. Each ten-search panel shares a tracker, challenges DDG at 400 ms, returns a Bing hit in 250 ms and adds 1500 ms before every subsequent provider invocation. Both opportunities arise from elapsed time, independent of query identity.

| Scenario                               | Bing calls | Marginalia wins | Network admissions | Hits under 5 s | Max ms |
| -------------------------------------- | ---------: | --------------: | -----------------: | -------------: | -----: |
| Previous ordering                      |         10 |               0 |                 11 |          10/10 |   2150 |
| Direct page, 400 ms                    |          8 |               2 |                 11 |          10/10 |   2150 |
| Slow first page, 1600 ms               |         10 |               0 |                 13 |          10/10 |   4150 |
| Empty page, 400 ms                     |         10 |               0 |                 13 |          10/10 |   3650 |
| One-second wait requested after 400 ms |         10 |               0 |                 13 |          10/10 |   3650 |

Separate unpaced searches start in an eligible cooldown. A direct hit takes 400 ms, a cutoff followed by Bing takes 1150 ms, and either an empty or a deferred page followed by Bing takes 650 ms. A 400 ms empty followed by a 4600 ms Bing hit fails the strict target at exactly 5000 ms. A double empty after Bing's retry fails despite finishing in 1150 ms. With guarded DNS validation, a 1600 ms lookup is cut off at 900 ms. Bing finishes at 1100 ms and the late DNS answer never dispatches.

## Prespecified live panel

[agent] Use one fresh process on the implementation commit and the existing [ten public queries](wider-repeat-v1.jsonl), five English and five Turkish, for three consecutive passes with shared provider health and caches. Keep all 30 outcomes. No paid API, forced failure, selected probe, concurrent panel or replacement run. The cap of 100 admissions includes failed prechecks, redirects, retries and continuations. Concurrency is one. Freeze source, emitted JavaScript, runner, lockfile and corpus before traffic and verify them afterwards.

```powershell
$env:SEARCH_PROVIDERS = 'duckduckgo,marginalia,bing'
node scripts/benchmark-providers.mjs --live --mode fallback --limit 10 --repeats 3 --delay 1500 --concurrency 1 --max-requests 100 --json evals/providers/cooldown-priority-live.json evals/providers/wider-repeat-v1.jsonl
```

Count hits with at least one parsed item and strict hits with total time below 5000 ms, including measured pacing. Use nearest-rank percentiles over all searches. Report Bing executions separately from wins and returned items, retaining cooldown skips, cached empties, wait handoffs, errors and retries. Also report per-search time after subtracting measured pacing. This adjusted view cannot simulate independent unpaced searches or measure MCP client latency. Compare against [#347](bing-window.md) descriptively. Different windows, upstream responses and shared state prevent a causal or sustained reliability claim.
