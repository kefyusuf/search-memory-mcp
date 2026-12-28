# Repeated Bing retry exposure and fallback outcomes — issue #308

[user] Goal: after merging #307, measure naturally occurring clean-empty retry exposure/recovery and resultful completion below five seconds at different times. Implementation is frozen at merge `a623d7c`.

## Prespecified protocol

[agent] This issue's measurement proposal is **three fresh-process windows starting at least 300 seconds apart**, using unchanged `wider-repeat-v1.jsonl` (ten queries, five English/five Turkish), three repetitions each, configured DDG/Marginalia/Bing fallback, concurrency one and 1,500-ms pacing per logical provider start. Maximum 100 actual free provider transport attempts per window, 300 total, including retry/redirect/continuation hops. No paid API/model, forced empty/query selection, favorable rerun or policy/deadline/wait/cooldown/pacing change. Keep failed windows without favorable replacement. This protocol is not a permanent release gate.

Commit protocol/analysis before live execution and freeze source/build/dependency/corpus identity. Finish local checks and main-merge workflows first; do not overlap windows or manually launched builds/tests. Provider health, query cache and prevalidation state reset per process and remain shared within each window; OS/network/upstream conditions are uncontrolled. q002 follows q001 and is not an isolated cold-network request.

Primary success is resultful completion **strictly below 5,000 ms including pacing**; exactly 5,000 fails. Nearest-rank percentiles include all runs, including fast resultless failures. Retain per-window and pooled 90-run statistics, every query/repetition, first/later groups, all nine q002 paths/headroom, source/health/query-cache/deferred/resumed and transport/phase counts. Preserve earlier #306 post-retry 30/30 and #304 pre-retry adverse 27/30 as separate denominators.

For each retry-bearing Bing invocation, record window/query/repetition, provider interval and UTC **counter observation time** (`finishedAt`), retry starts, admitted transport hops, wait phase, provider outcome/count, selected final source/resultfulness/latency and strict threshold. Separate provider recovery, selected Bing wins and downstream recovery after still-empty/failed retry. Starts can precede budget admission and are not guaranteed successful wire dispatch. An initial clean-empty timestamp, exact second-request dispatch and all skipped-retry reasons are not exported. Zero-counter clean-empty records remain explicit, without inventing a reason for skipping.

Report retry/no-retry run cohorts, successful/empty/error retry outcomes and source/state effects. Missing phase fields are not zero measurements and overlapping/multi-hop phases are not additive. Older pre-retry receipts have no retry feature/counter; unavailable telemetry is not failed exposure. Naturally zero live retry exposure must remain explicit and must never trigger extra or selected queries.

These clustered single-day, single-workstation/network windows do not establish sustained/cross-day/region SLO, independent-trial confidence or relevance equivalence. An observed Bing retry recovery does not prove what an unexecuted Marginalia continuation would have returned, nor global causal availability or saved time. Native paid model/client inference is not newly qualified. Broader reliability remains open in #246.

## Retained window observations

| Window | UTC start                | Resultful | Resultful <5s | p50 ms | p95 ms | Maximum ms | HTTP | Retry starts | Bing provider recoveries |
| ------ | ------------------------ | --------: | ------------: | -----: | -----: | ---------: | ---: | -----------: | -----------------------: |
| 1      | 2026-12-28T12:41:53.976Z |     30/30 |         26/30 |   2673 |   8958 |      11210 |   44 |            1 |                        1 |
| 2      | 2026-12-28T12:47:52.575Z |     29/30 |         26/30 |   1982 |   7139 |      10456 |   45 |            1 |                        0 |
| 3      | 2026-12-28T12:53:50.409Z |     30/30 |         30/30 |   3289 |   3672 |       4119 |   55 |            1 |                        1 |

Pooled: **89/90 resultful, 82/90 (91.1%) resultful strictly below five seconds**, p50 3282 ms, p95 7139 ms, maximum 11210 ms. Actual start spacings: [358.599, 357.834] seconds. Network totals: `{"failures": 4, "rejected": 0, "requests": 144}`; no paid execution.

### Every retry-bearing invocation

Retry starts **3**, invocation records 3; provider returned results 2, selected Bing wins 2, still empty 1, retry errors 0, downstream recovered searches 0, resultful <5s after any retry outcome 1.

Counter observation time is the provider invocation finish, not initial-empty or exact retry-wire time. Hops can include redirects or failed transports; a retry start can be denied admission. These observations do not establish the unexecuted Marginalia counterfactual.

| Window / query / repeat | UTC counter observation  | Retry starts / hops | Wait phase ms | Provider outcome / count | Selected source | Search result count | Total ms | Resultful <5s |
| ----------------------- | ------------------------ | ------------------- | ------------: | ------------------------ | --------------- | ------------------: | -------: | ------------- |
| 1 / q005 / 2            | 2026-12-28T12:43:11.089Z | 1 / 2               |           250 | ok / 10                  | bing            |                  10 |     8958 | False         |
| 2 / q005 / 2            | 2026-12-28T12:49:01.151Z | 1 / 2               |           261 | empty / 0                | none            |                   0 |     4097 | False         |
| 3 / q005 / 2            | 2026-12-28T12:54:37.071Z | 1 / 2               |           252 | ok / 10                  | bing            |                  10 |     3663 | True          |

withRetry: 1/3 resultful below five seconds, p50 4097 ms, p95 8958 ms, maximum 8958 ms. These conditional populations differ in query/upstream state and are not randomized controls.

withoutRetry: 81/87 resultful below five seconds, p50 3280 ms, p95 6809 ms, maximum 11210 ms. These conditional populations differ in query/upstream state and are not randomized controls.

Zero-counter clean-empty Bing records: `[]`. Native metadata cannot distinguish every skipped-retry reason; do not infer an eligibility bug or header value.

### All nine q002 paths

| Window / repeat | Total ms | Headroom to 5,000 ms | Pacing ms | Source | Results | Attempt path                                                 |
| --------------- | -------: | -------------------: | --------: | ------ | ------: | ------------------------------------------------------------ |
| 1 / 1           |     6809 |                -1809 |      3014 | bing   |      10 | duckduckgo:backoff:0 → marginalia:error:2504 → bing:ok:1291  |
| 1 / 2           |     4534 |                  466 |      3018 | bing   |      10 | duckduckgo:backoff:0 → marginalia:deferred:576 → bing:ok:940 |
| 1 / 3           |     2045 |                 2955 |      1504 | bing   |      10 | duckduckgo:backoff:0 → marginalia:backoff:0 → bing:ok:541    |
| 2 / 1           |     7139 |                -2139 |      3015 | bing   |      10 | duckduckgo:backoff:0 → marginalia:error:2507 → bing:ok:1617  |
| 2 / 2           |     3761 |                 1239 |      3023 | bing   |      10 | duckduckgo:backoff:0 → marginalia:deferred:318 → bing:ok:419 |
| 2 / 3           |     1982 |                 3018 |      1510 | bing   |      10 | duckduckgo:backoff:0 → marginalia:backoff:0 → bing:ok:472    |
| 3 / 1           |     3491 |                 1509 |      3017 | bing   |      10 | duckduckgo:backoff:0 → marginalia:deferred:303 → bing:ok:171 |
| 3 / 2           |     3282 |                 1718 |      3015 | bing   |      10 | duckduckgo:backoff:0 → marginalia:deferred:109 → bing:ok:158 |
| 3 / 3           |     3289 |                 1711 |      3016 | bing   |      10 | duckduckgo:backoff:0 → marginalia:deferred:103 → bing:ok:171 |

q002 overall: 7/9 resultful below five seconds, p95 7139 ms, maximum 7139 ms.

q002 firstUse: 1/3 resultful below five seconds, p95 7139 ms, maximum 7139 ms.

q002 repeats: 6/6 resultful below five seconds, p95 4534 ms, maximum 4534 ms.

q002 withHandoff: 5/5 resultful below five seconds, p95 4534 ms, maximum 4534 ms.

q002 withoutHandoff: 2/4 resultful below five seconds, p95 7139 ms, maximum 7139 ms.

### Sources, health/cache and transport accounting

Winning provider calls/items: `{"returnedItems": {"bing": 820, "marginalia": 51}, "winningCalls": {"bing": 82, "marginalia": 7, "none": 1}}`. Counts do not represent unique URLs/domains or relevance.

| Window | Provider   | Initial logical calls | Error | Backoff | Query cached-empty | Deferred | Resumed records | Transport hops |
| ------ | ---------- | --------------------: | ----: | ------: | -----------------: | -------: | --------------: | -------------: |
| 1      | duckduckgo |                     1 |     1 |      29 |                  0 |        0 |               0 |              1 |
| 1      | marginalia |                    14 |     3 |      15 |                  0 |        9 |               0 |             14 |
| 1      | bing       |                    28 |     0 |       0 |                  0 |        0 |               0 |             29 |
| 2      | duckduckgo |                     1 |     1 |      29 |                  0 |        0 |               0 |              1 |
| 2      | marginalia |                    14 |     2 |      15 |                  0 |       11 |               1 |             15 |
| 2      | bing       |                    28 |     0 |       0 |                  0 |        0 |               0 |             29 |
| 3      | duckduckgo |                     1 |     1 |      29 |                  0 |        0 |               0 |              1 |
| 3      | marginalia |                    26 |     0 |       0 |                  3 |       21 |               0 |             26 |
| 3      | bing       |                    27 |     0 |       0 |                  0 |        0 |               0 |             28 |

firstRepetition: 24/30 resultful below five seconds, p50 3491 ms, p95 10456 ms, maximum 11210 ms.

laterRepetitions: 58/60 resultful below five seconds, p50 2045 ms, p95 4369 ms, maximum 8958 ms.

### Every adverse search

| Window / query / repeat | Total ms | Results | Source |
| ----------------------- | -------: | ------: | ------ |
| 1 / q001 / 1            |    11210 |      10 | bing   |
| 1 / q002 / 1            |     6809 |      10 | bing   |
| 1 / q003 / 1            |     7241 |      10 | bing   |
| 1 / q005 / 2            |     8958 |      10 | bing   |
| 2 / q001 / 1            |    10456 |      10 | bing   |
| 2 / q002 / 1            |     7139 |      10 | bing   |
| 2 / q003 / 1            |     5588 |      10 | bing   |
| 2 / q005 / 2            |     4097 |       0 | none   |

### Separate historical denominators

| Cohort | Resultful | Resultful <5s | p95 ms | Maximum ms | Retry telemetry |
|---|---:|---:|---:|---|
| #306 previous post-retry panel | 30/30 | 30/30 | 3502 | 3514 | available |
| #304 previous pre-retry adverse panel | 27/30 | 27/30 | 3388 | 3530 | pre-feature / unavailable |

The [summary](retry-windows-v1-summary.json) retains all window/query/repetition/source/state/phase groups, retry and no-retry cohorts, every activation/retry event and all 90 run paths. Raw receipts: [one](retry-windows-v1-w1.json), [two](retry-windows-v1-w2.json), [three](retry-windows-v1-w3.json). Earlier evidence remains unchanged.

## Verification and interpretation

All three live retry observations are **q005/repetition two**, one per window; they are not three independent queries. Window one returned ten Bing results after retry, selected at **8,958 ms**; window two remained empty and the full search was resultless at **4,097 ms**; window three returned ten selected Bing results at **3,663 ms**. Thus provider recovery was **2/3**, while combined resultful completion below five seconds was **1/3**. These are descriptive counts, not a general recovery probability. No retry error or skipped zero-counter clean-empty record was observed. The retry wait phases were 250/261/252 ms, with two transport hops each.

There were **seven resultful searches at or above five seconds and one fast resultless search**. Six of the seven slow searches were q001/q002/q003 in the first repetitions of windows one/two; the remaining slow search was the recovered retry in window one. First repetitions were 24/30 below the target; later repetitions 58/60. q002's first-use group was only 1/3 below five seconds, versus 6/6 later repeats. Its two slow calls included approximately 2.5 seconds of failed initial Marginalia work plus approximately three seconds of unchanged logical-start pacing, before Bing completed. This initial-path cost is distinct from retry overhead and cannot be removed by trimming the 250-ms retry delay.

For the slow recovered retry, Bing's aggregate work was 3,434 ms: URL/DNS validation 2,025 ms, connection/headers 977 ms, body 137 ms, parse 44 ms and retry wait 250 ms (rounding leaves about 1 ms). DNS subphases overlap validation and must not be added again; neither individual HTTP duration is exported. The complete search also included 2,504 ms of failed Marginalia work and 3,018 ms pacing. Window two's still-empty retry was followed by a resumed Marginalia challenge and no search result; this is not a clean-empty or cached-empty recovery. Its entire exhaustion path is retained and legitimate challenge/cooldown remains authoritative. Overall 89/90 resultfulness and 82/90 strict success do not establish sustained five-second consistency.

[agent] Next priority for review: reduce first-use DDG/Marginalia validation/fallback cost and examine the remaining double-empty exhaustion path while preserving security, waits, deadlines, cooldown and explicit source-preference tradeoffs. Additional retry loops would not address the observed initial-path latency floor and are not adopted by this evidence increment.

Protocol/analysis/verifier were committed before execution at `1bba33d`; product implementation was frozen at merged `a623d7c`. Measurement build, offline producer/verifier fixtures and full historical round trip passed first, and main-merge workflows completed before window one. Source/build/dependency/corpus identities were verified unchanged afterward. No manually launched build/test or other window was overlapped with live execution.

Independent Node verification recomputes every window/pooled/query/repetition/q002, source/activation/provider/phase, retry/cohort/outcome/source attribution, separate historical group, UTC spacing and SHA-256 hash. Fixtures cover actual Bing recovery, still-empty then downstream recovery, error/admission-denied retry, no-retry clean empty, empty cohorts, missing/zero phases and the strict 5,000-ms boundary.

Offline: `python -B evals/providers/retry-windows-v1-analyze.py`, `npx --no-install biome format --write evals/providers/retry-windows-v1-summary.json`, then `node evals/providers/retry-windows-v1-verify.mjs`. Hash checks require the frozen build/dependencies and canonical JSON bytes. Native paid model/client inference was not newly qualified.

Retry recovery is provider-level evidence; a selected Bing win does not prove a pending Marginalia continuation would have failed. If exposure is zero, no live retry-recovery effect can be estimated; keep it explicit and retain the controlled #306 fixture separately. Query/source/health/cache populations and upstream/network state confound global before/after comparisons. These few clustered single-workstation/network windows do not prove sustained/cross-day/region SLO, independent-trial confidence, global causal gain or relevance equivalence. The broader consistency objective remains open in #246.
