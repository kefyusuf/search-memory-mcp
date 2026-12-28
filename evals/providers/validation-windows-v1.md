# Repeated DNS-reuse and fallback observations — issue #302

Source: user request after merging #301 at `7e0d8a1b0b8d23eb4653f4ad8a6189d2b8c9bf53`.

## Prespecified protocol

Three fresh-process windows with starts at least 300 seconds apart, unchanged `wider-repeat-v1.jsonl` ten-query panel (five English/five Turkish), three repetitions each, configured DDG/Marginalia/Bing fallback, concurrency one, 1,500-ms pacing per logical start. Maximum 100 actual free HTTP attempts per window, 300 total; no paid API/model calls. Run only the three planned invocations; no forced exposure, favorable rerun, query selection or policy/timeout/wait/cooldown change. A resultful run must complete **strictly below 5,000 ms including pacing**; exactly 5,000 fails. Percentiles use nearest rank over all runs, including errors/resultless outcomes.

Commit protocol/analysis before execution and freeze source/build/dependency/corpus identity. Finish main-merge workflows and local build/checks before execution; do not overlap windows or manually launched tests/builds. All slow/resultless/error/cache/backoff/deferred/resumed records remain in the denominator. Processes reset provider health/query cache/prevalidation state, but OS/network/upstream state is uncontrolled. q002 follows q001 and is not an isolated cold-network request.

Report per-window and pooled 90-run rates/p50/p95/max; every query/repetition, first versus later repetitions, all nine q002 paths, sources/cache/state, HTTP/error/cooldown and deferred/resumed counts. Preserve #300's single window and #298's three earlier windows as separate cohorts, never combine them with the current denominator.

For every transport-bearing provider invocation record, retain URL-validation, DNS, socket lookup, connection/headers, body, wait and parse phases. A DNS-observed cohort contains a `dns4Ms` or `dns6Ms` field even when rounded to zero; a near-zero/no-DNS cohort has neither DNS field and an observed `urlValidationMs <= 1`; all remaining no-DNS records form an explicit other cohort. Exclude backoff/query-cache records without transport from these phase cohorts. Multi-hop phases are aggregated within invocation records, not individual hop latencies. Missing phase fields are not zero measurements; overlapping DNS/socket/connect timings must not be added together.

Native metadata has **no explicit validation-cache-hit counter**. Near-zero/no-DNS records are compatible with prevalidation reuse, not exact hit counts or causal saved milliseconds. No fresh DNS on a warm already-public socket during the ten-second preflight reuse window is the documented tradeoff; every new connection retains guarded peer validation. This evidence increment changes no product code, security policy, cache TTL, provider preference or acceptance criterion.

Three clustered same-morning windows on one workstation/network cannot establish cross-day/region reliability, independent-trial confidence, sustained SLO, source/relevance equivalence or causal before/after improvement. Keep changed upstream/error/cooldown/source state explicit. Existing deterministic controls demonstrate avoidable DNS work; live observations measure consistency under the recorded conditions.

## Retained observations

| Window | UTC start                | Resultful | Resultful <5s | p50 ms | p95 ms | Maximum ms | HTTP |
| ------ | ------------------------ | --------: | ------------: | -----: | -----: | ---------: | ---: |
| 1      | 2026-12-28T06:12:17.854Z |     30/30 |         30/30 |   2812 |   4463 |       4621 |   56 |
| 2      | 2026-12-28T06:17:41.030Z |     30/30 |         30/30 |   2838 |   4450 |       4653 |   56 |
| 3      | 2026-12-28T06:23:05.167Z |     30/30 |         30/30 |   2808 |   4525 |       4641 |   56 |

Pooled: **90/90 resultful, 90/90 (100.0%) resultful strictly below five seconds**; p50 2838 ms, p95 4463 ms, maximum 4653 ms. UTC start spacings: [323.176, 324.137] seconds. Network totals: `{"failures": 0, "rejected": 0, "requests": 168}`; zero paid API/model calls.

### All nine q002 observations

| Window / repeat | Total ms | Pacing ms | Results | Source | Attempt path: provider/status/ms                                             |
| --------------- | -------: | --------: | ------: | ------ | ---------------------------------------------------------------------------- |
| 1 / 1           |     4621 |      3006 |      10 | bing   | duckduckgo:backoff:0 → marginalia:empty:1416 → bing:ok:200                   |
| 1 / 2           |     1706 |      1513 |      10 | bing   | duckduckgo:backoff:0 → marginalia:empty:0 [query cached-empty] → bing:ok:193 |
| 1 / 3           |     1685 |      1503 |      10 | bing   | duckduckgo:backoff:0 → marginalia:empty:0 [query cached-empty] → bing:ok:183 |
| 2 / 1           |     4653 |      3009 |      10 | bing   | duckduckgo:backoff:0 → marginalia:empty:1467 → bing:ok:176                   |
| 2 / 2           |     1771 |      1501 |      10 | bing   | duckduckgo:backoff:0 → marginalia:empty:0 [query cached-empty] → bing:ok:271 |
| 2 / 3           |     1754 |      1506 |       4 | bing   | duckduckgo:backoff:0 → marginalia:empty:0 [query cached-empty] → bing:ok:248 |
| 3 / 1           |     4641 |      3015 |      10 | bing   | duckduckgo:backoff:0 → marginalia:empty:1455 → bing:ok:170                   |
| 3 / 2           |     1697 |      1509 |      10 | bing   | duckduckgo:backoff:0 → marginalia:empty:0 [query cached-empty] → bing:ok:188 |
| 3 / 3           |     1739 |      1504 |      10 | bing   | duckduckgo:backoff:0 → marginalia:empty:0 [query cached-empty] → bing:ok:235 |

q002 overall: 9/9 resultful below five seconds; p95 4653 ms, maximum 4653 ms.

q002 firstUse: 3/3 resultful below five seconds; p95 4653 ms, maximum 4653 ms.

q002 repeats: 6/6 resultful below five seconds; p95 1771 ms, maximum 1771 ms.

q002 withHandoff: 0/0 resultful below five seconds; p95 None ms, maximum None ms.

q002 withoutHandoff: 9/9 resultful below five seconds; p95 4653 ms, maximum 4653 ms.

q002 transport-bearing phase records (missing means unobserved, not zero):

| Window / repeat | Provider   | Cohort        | Validation ms | Connect/headers ms | Body ms | Wait ms | HTTP hops |
| --------------- | ---------- | ------------- | ------------: | -----------------: | ------: | ------: | --------: |
| 1 / 1           | marginalia | dnsObserved   |            18 |                345 |       1 |    1008 |         2 |
| 2 / 1           | marginalia | dnsObserved   |            69 |                345 |       1 |    1012 |         2 |
| 3 / 1           | marginalia | dnsObserved   |            13 |                394 |       1 |    1005 |         2 |
| 1 / 1           | bing       | nearZeroNoDns |             0 |                131 |      39 | missing |         1 |
| 1 / 2           | bing       | dnsObserved   |             9 |                117 |      45 | missing |         1 |
| 1 / 3           | bing       | dnsObserved   |             9 |                 98 |      44 | missing |         1 |
| 2 / 1           | bing       | nearZeroNoDns |             0 |                 93 |      51 | missing |         1 |
| 2 / 2           | bing       | dnsObserved   |            25 |                144 |      71 | missing |         1 |
| 2 / 3           | bing       | dnsObserved   |             4 |                130 |     100 | missing |         1 |
| 3 / 1           | bing       | nearZeroNoDns |             0 |                 93 |      49 | missing |         1 |
| 3 / 2           | bing       | dnsObserved   |            11 |                112 |      41 | missing |         1 |
| 3 / 3           | bing       | dnsObserved   |            24 |                179 |      15 | missing |         1 |

### DNS observations and remaining phases

Records below have transport metadata. DNS observed means field presence, including rounded zero. Near-zero/no-DNS is compatible with prevalidation reuse, not a direct cache-hit counter. Distributions are per invocation, potentially aggregating multiple HTTP hops. Missing phases are excluded from the corresponding distribution; DNS/socket phases overlap other phases.

| Window | Provider   | Transport-bearing records | HTTP hops | DNS observed | Near-zero / no DNS | Other / no DNS | Validation p95/max ms | Connect/headers p95/max ms | Body p95/max ms |
| ------ | ---------- | ------------------------: | --------: | -----------: | -----------------: | -------------: | --------------------- | -------------------------- | --------------- |
| 1      | bing       |                        10 |        10 |            6 |                  4 |              0 | 13 / 13               | 160 / 160                  | 68 / 68         |
| 1      | marginalia |                        23 |        45 |            8 |                 15 |              0 | 7 / 18                | 625 / 633                  | 2 / 2           |
| 2      | bing       |                        10 |        10 |            6 |                  4 |              0 | 79 / 79               | 192 / 192                  | 120 / 120       |
| 2      | marginalia |                        23 |        45 |            8 |                 15 |              0 | 22 / 69               | 746 / 893                  | 6 / 9           |
| 3      | bing       |                        10 |        10 |            6 |                  4 |              0 | 24 / 24               | 179 / 179                  | 70 / 70         |
| 3      | marginalia |                        23 |        45 |            8 |                 15 |              0 | 5 / 13                | 695 / 728                  | 2 / 3           |

Pooled phase comparisons (separate, unpaired cohorts):

| Cohort                              | Provider   | Records | DNS observed | Near-zero/no DNS | Validation p95/max ms | Connect/headers p95/max ms | Body p95/max ms |
| ----------------------------------- | ---------- | ------: | -----------: | ---------------: | --------------------- | -------------------------- | --------------- |
| Current 90                          | bing       |      30 |           18 |               12 | 34 / 79               | 179 / 192                  | 100 / 120       |
| Current 90                          | marginalia |      69 |           24 |               45 | 13 / 69               | 695 / 893                  | 3 / 9           |
| #300 prior DNS-reuse single window  | bing       |      10 |            6 |                4 | 119 / 119             | 559 / 559                  | 117 / 117       |
| #300 prior DNS-reuse single window  | marginalia |      23 |            8 |               15 | 14 / 17               | 728 / 776                  | 5 / 8           |
| #298 before DNS-reuse three windows | bing       |      87 |           87 |                0 | 2840 / 3124           | 2506 / 4938                | 1338 / 3155     |
| #298 before DNS-reuse three windows | marginalia |      13 |           12 |                0 | 2500 / 2500           | 1049 / 1049                | 11 / 11         |

### Provider source and health state

Winning calls and returned item counts: `{"returnedItems": {"bing": 279, "marginalia": 474}, "winningCalls": {"bing": 30, "marginalia": 60}}`. These are providers/items, not unique URLs/domains or relevance.

| Window | Provider   | Logical initial calls | Error | Backoff records | Query cached-empty | Deferred | Resumed records | HTTP hops |
| ------ | ---------- | --------------------: | ----: | --------------: | -----------------: | -------: | --------------: | --------: |
| 1      | duckduckgo |                     1 |     1 |              29 |                  0 |        0 |               0 |         1 |
| 1      | marginalia |                    23 |     0 |               0 |                  6 |        0 |               0 |        45 |
| 1      | bing       |                    10 |     0 |               0 |                  0 |        0 |               0 |        10 |
| 2      | duckduckgo |                     1 |     1 |              29 |                  0 |        0 |               0 |         1 |
| 2      | marginalia |                    23 |     0 |               0 |                  6 |        0 |               0 |        45 |
| 2      | bing       |                    10 |     0 |               0 |                  0 |        0 |               0 |        10 |
| 3      | duckduckgo |                     1 |     1 |              29 |                  0 |        0 |               0 |         1 |
| 3      | marginalia |                    23 |     0 |               0 |                  6 |        0 |               0 |        45 |
| 3      | bing       |                    10 |     0 |               0 |                  0 |        0 |               0 |        10 |

firstRepetition: 30/30 resultful below five seconds, p95 4641 ms, maximum 4653 ms.

laterRepetitions: 60/60 resultful below five seconds, p95 3216 ms, maximum 3471 ms.

### Every adverse observation

| Window / query / repeat | Total ms | Results | Source |
| ----------------------- | -------: | ------: | ------ |
| None                    |        — |       — | —      |

Activation totals: `{"byQuery": {}, "deferredRecords": 0, "requestedWaitHistogram": {}, "resumedExecutionSegments": 0, "resumedRecords": 0, "runsWithHandoff": 0}`. All individual activation/continuation records, phase observations, query/repetition/source groups and all 90 paths remain in the [summary](validation-windows-v1-summary.json); raw receipts are [window one](validation-windows-v1-w1.json), [two](validation-windows-v1-w2.json), [three](validation-windows-v1-w3.json). A zero resumed/deferred count is an unobserved live branch, not successful coverage.

### Separate latency cohorts

| Cohort                              | Resultful | Resultful <5s | p95 ms | Maximum ms |
| ----------------------------------- | --------: | ------------: | -----: | ---------: |
| #300 prior DNS-reuse single window  |     30/30 |         30/30 |   4476 |       4625 |
| #298 before DNS-reuse three windows |     84/90 |         69/90 |   9754 |      14742 |

## Verification and interpretation

The phase pattern repeated exactly in all three windows: Bing had six DNS-observed/four near-zero-no-DNS records; Marginalia had eight DNS-observed/15 near-zero-no-DNS records. Across 99 transport-bearing Bing/Marginalia invocation records, 57 had no DNS phase and zero measured validation. Bing validation p95/max was 34/79 ms; Marginalia was 13/69 ms. Current connection/header and body phases were also much healthier than the earlier adverse cohort, so the total latency difference cannot be attributed to DNS reuse alone. The provider/query populations differ too: Bing won 30 current calls versus 81 of the earlier 90, while Marginalia won 60 versus three.

Each window returned 20 Marginalia/ten Bing winning calls, without Marginalia errors/backoff or transport failures. DuckDuckGo still challenged once per fresh process (three errors and 87 cooldown records); this work does not remove actual challenges. There were 18 existing query cached-empty records, including six later q002 Marginalia attempts. Those are separate from validation reuse and make repeated q002 calls cheaper than its fresh-state path. Fresh-state q002 took 4,621/4,653/4,641 ms, leaving only 347 ms at the worst observed case; later q002 calls took 1,685–1,771 ms. No live deferred or resumed record occurred. These observations support consistency within this sampled interval, while the small remaining fresh-state margin and unobserved slow-network/continuation conditions leave broader reliability open.

Protocol/analysis/verifier were committed before window one (`f0c029d`). Merge workflows and the measurement build/offline fixtures completed first. Frozen source/build/dependency/corpus hashes were checked after the windows. Independent Node verification recomputes all window/pooled/query/repetition/q002, source/activation/provider/phase cohorts and exact distributions, historical groups, UTC spacing and SHA-256 provenance. Fixtures distinguish missing phases from observed zero, exclude query cache/backoff from transport cohorts, retain multi-hop counts and cover empty cohorts and the strict 5,000-ms boundary.

Offline: `python -B evals/providers/validation-windows-v1-analyze.py`, `npx --no-install biome format --write evals/providers/validation-windows-v1-summary.json`, then `node evals/providers/validation-windows-v1-verify.mjs`. Provenance verification requires the frozen build/dependencies; canonical JSON formatting restores the committed bytes.

The deterministic [#300 controls](validation-reuse-v1.md) establish avoidable repeated DNS prevalidation and a 1,900-ms delayed-DNS Marginalia continuation under the unchanged 2,500-ms budget. Current live phase cohorts measure exposure and timing under recorded conditions, not causal saved time. Differences in provider/error/cooldown/query-cache state and upstream/network load remain confounders. No runtime validation-hit telemetry, fixed-peer paired A/B, cross-day/region coverage or independent-trial confidence is available. The broader sustained five-second objective remains open; prioritize any retained adverse phase/source paths without bypassing caller deadlines, upstream waits, socket checks or cooldowns.
