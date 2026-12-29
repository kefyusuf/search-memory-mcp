# Bing first-fetch timing from Marginalia history (#345)

[user] Reduce lost Bing results and improve strict five-second fallback completion using recent Marginalia success.

## Decision

[agent] Use a non-sliding two-minute freshness window measured with the provider tracker's monotonic clock. This matches the scale of the existing Marginalia negative cache and base cooldown. It is a tunable choice. A non-empty parsed result starts the window. A later live empty, error, challenge or rate limit clears the signal. Cached empties only affect eligibility for their exact query. Cancellation and a deferred wait are neutral. Provider health stores no query or result text for this decision.

The adaptive limit applies only to the first Bing fetch with an untried, closed Marginalia peer that has no matching cached empty. It covers validation, redirects, connection and body. The deadline is still shared with the other providers. Calculate the allowance from remaining time minus reserve and 100 ms for completion, respecting the floor. If the minimum alone would consume all remaining time, the original 2000 ms floor protects late Bing hits.

| Evidence when Bing starts                       | Reserve ms | Floor ms | Bing allowance (ms) after 1000 ms on DDG |
| ----------------------------------------------- | ---------: | -------: | ---------------------------------------: |
| Recent Marginalia hit                           |       2100 |     1800 |                                     1800 |
| No recent hit and this DDG validation timed out |        500 |     2000 |                                     3400 |
| Other eligible cases                            |       1800 |     2000 |                                     2100 |

The recent hit takes precedence. Its reserve covers the prior 900 ms DNS plus two 100 ms responses and a one-second wait page. The smaller reserve after an unproven DNS handoff leaves time for a direct hit while giving a slow Bing response a chance. These are soft allocations. Floors and provider waits can exceed the target. The optional clean-empty retry policy, outer 15-second Bing limit, caller cancellation, single-probe handling, network guards and provider ordering are unchanged.

## Matched virtual-time results

Replay the [#344 grid](marginalia-dns.md) on both sides of the decision. Each cell starts with cold caches. Recent rows seed one non-empty Marginalia observation on the tracker alone. All 24 default cells force the same DDG prevalidation timeout. The ten single-peer controls are excluded from the totals. Strict completion means a positive result in less than 5000 ms. Percentiles use nearest rank across all 24 searches, including misses.

| Pacing per subsequent provider | Policy                                       | Hits | Strict | Bing / Marginalia hits | p95 ms | Max ms |
| ------------------------------ | -------------------------------------------- | ---: | -----: | ---------------------: | -----: | -----: |
| 0                              | [#344](marginalia-dns-0.csv)                 |   15 |     14 |                  6 / 9 |   4700 |   5200 |
| 0                              | [No recent hit](adaptive-bing-cold-0.csv)    |   18 |     18 |                 12 / 6 |   4100 |   4100 |
| 0                              | [Recent hit](adaptive-bing-recent-0.csv)     |   15 |     15 |                  6 / 9 |   4400 |   4900 |
| 1500 ms                        | [#344](marginalia-dns-1500.csv)              |   15 |      8 |                  6 / 9 |   7600 |   8100 |
| 1500 ms                        | [No recent hit](adaptive-bing-cold-1500.csv) |   15 |      8 |                  6 / 9 |   7600 |   8100 |
| 1500 ms                        | [Recent hit](adaptive-bing-recent-1500.csv)  |   15 |      8 |                  6 / 9 |   7400 |   7900 |

Without recent evidence three previous misses became Bing hits. Three other results switched from Marginalia to Bing. With recent evidence one late Marginalia hit moved from 5200 to 4900 ms. Neither run lost a previously successful cell in this grid. With benchmark pacing the extra 3000 ms across two handoffs still dominates. Pacing is separately executed and cannot be subtracted to infer client latency.

## Counterexamples outside the grid

- When Bing DNS stalls for 6000 ms and Marginalia serves the 400 ms DNS wait page, the unproven path takes 6000 ms, versus 4400 ms after a recent hit. A direct Marginalia hit still completes in 4600 ms on the unproven path.
- A 1900 ms Bing lookup plus a 100 ms response succeeds at 3000 ms without prior success. A recent Marginalia hit cuts Bing off at 1800 ms. If Marginalia now returns empty, this search loses the result. The miss clears confidence for subsequent calls.

These synthetic cases demonstrate the tradeoff. They do not estimate live provider reliability, end-to-end MCP latency or relevance. Do not pool the two history profiles as an estimate of production traffic.

## Native timers

The [#344 native panel](marginalia-dns.md) used eight selected profiles. In each of two passes, run both history states in separate processes and reverse the order in the second pass. Each process repeats all eight profiles three times without pacing. These are real Node timers on Windows (Node 24.22.0) with simulated DNS and HTTP. The history signal is seeded independently for each row. The earlier benchmark is historical, not interleaved.

| Bing       | Marginalia | Marginalia DNS ms | No recent hit, totals ms            | Recent hit, totals ms               |
| ---------- | ---------- | ----------------: | ----------------------------------- | ----------------------------------- |
| unresolved | direct     |               100 | 1580, 1495, 1487 / 1559, 1482, 1484 | 1586, 1494, 1483 / 1582, 1491, 1495 |
| empty      | wait       |               400 | 3240, 3242, 3222 / 3228, 3239, 3239 | 3251, 3229, 3228 / 3252, 3235, 3225 |
| slow       | wait       |               400 | 4120, 4137, 4123 / 4129, 4139, 4123 | 4461, 4454, 4446 / 4444, 4457, 4451 |
| slow       | wait       |               699 | 4118, 4136, 4123 / 4128, 4138, 4129 | 4752, 4750, 4752 / 4762, 4739, 4751 |
| slow       | late       |               900 | 4140, 4131, 4130 / 4121, 4133, 4134 | 4949, 4948, 4945 / 4957, 4958, 4952 |
| slow       | timeout    |              1200 | 4127, 4121, 4134 / 4135, 4129, 4129 | 3827, 3836, 3824 / 3817, 3835, 3840 |
| off        | late       |               900 | 3154, 3151, 3142 / 3146, 3145, 3137 | 3138, 3154, 3164 / 3124, 3149, 3145 |
| slow       | off        |                 - | 4136, 4124, 4130 / 4121, 4130, 4133 | 4117, 4121, 4115 / 4132, 4129, 4129 |

Each cell separates the two passes with a slash. The last two rows are single-peer controls. A fast call with no result counts as a failure.

| Default chain, 36 calls per state | Hits | Strict | Bing / Marginalia hits | Maximum ms |
| --------------------------------- | ---: | -----: | ---------------------: | ---------: |
| Historical #344                   |   30 |     18 |                 0 / 30 |       5262 |
| No recent hit                     |   36 |     36 |                24 / 12 |       4140 |
| Recent hit                        |   30 |     30 |                 0 / 30 |       4958 |

When recent evidence was present, all six Marginalia validation timeouts still lost the result. In the 900 ms wait-page profile the slowest hit left only 42 ms of headroom. Without evidence, Bing supplied all 24 slow-profile hits, so higher availability in this subset comes with more reliance on Bing. Both history states passed all 12 single-peer controls. The later guard for an already exhausted target was checked separately and does not apply to these first-fetch decisions.

## Reproduction

Run `npm test -- marginalia-dns recent-recovery` to replay the virtual matrix, confidence expiry, failed recovery and retry checks. To rerun the optional timing sample in a fresh PowerShell session, use the following. Each native-dns line records a sample. Timing assertions stay out of CI.

```powershell
$env:MARGINALIA_DNS_NATIVE = "1"
foreach ($recent in "false", "true", "true", "false") {
  npm test -- marginalia-dns -t "native DNS timing sample with recent success $recent" --disableConsoleIntercept --silent=false
}
```
