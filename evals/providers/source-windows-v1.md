# Time-separated fallback latency and provider sources — issue #292

## Prespecified protocol

Source: the user's request after merging #291. Execute **three fresh-process windows starting at least five minutes apart**. Each uses the unchanged ten-query `wider-repeat-v1.jsonl` panel (five English/five Turkish), three repetitions, default configured DDG/Marginalia/Bing, concurrency one, shared application cache/health inside a window and **1,500 ms pacing per actual provider invocation**. State resets between windows, but OS/network/upstream state is uncontrolled. First repetition does not imply cold OS/TLS/DNS.

Limits: **100 actual HTTP per window, 300 total**, no paid API/model calls, only three prespecified invocations and no favorable reruns. Retain every error, empty response, slow/resultless run, cache hit and backoff record. Freeze implementation/build/corpus before execution, finish main-merge CI first and do not launch local tests/builds during windows. Actual raw UTC starts determine spacing. This is same-evening sampling on one workstation/network, not cross-day/hour/region qualification or an independent-trial confidence experiment.

Primary success remains resultful completion **strictly below 5,000 ms including pacing**; exactly 5,000 fails. Publish window/pooled p50/p95/max and resultful-under-threshold rates, every query/repetition and first-versus-later breakdown, provider phases and network/cache/backoff counts. Preserve excluding-pacing metrics as secondary. Do not blend historical runs into the 90-search denominator.

For every query/repetition/window, attribute the returned source to its actual successful provider attempt, retain returned-item counts and the full safe attempt path, and mark whether DDG challenge was immediately followed by Bing before Marginalia. Show first-call and later preference behavior. Compare the retained #288 three windows and #290 single window descriptively with separate denominators. A provider-source count is not result-domain diversity, relevance, overlap, correctness or source equivalence; raw result content is not collected. Returned-item totals count repeated appearances, not distinct documents. Uncalled Marginalia outcomes are unknown. No new routing, timeout, release gate or sustained SLO is introduced.

Implementation is frozen at merge commit `34b1c43509ba411698298743a749cfd219ae7fa3`; source/build/corpus identities accompany retained receipts. The request-local #290 preference tradeoff remains explicit: after a same-call typed DDG challenge, eligible configured Bing can provide the first usable result instead of pending Marginalia; Bing empty/error/filtered recovery is covered by existing deterministic tests, not assumed to occur in these windows.

## Retained latency observations

The protocol/analysis was committed before execution at `2d4b2a1` and clarified at `1370a04`. Build and main-merge CI/CodeQL/Docker workflows completed before window one; no local tests or builds ran during windows. All three benchmark processes exited zero. Only the three prespecified invocations were made, without favorable reruns or discarded outcomes. [Summary and complete 90-row source ledger](source-windows-v1-summary.json), [source/build/corpus/artifact provenance](source-windows-v1-provenance.json).

| Window                         | UTC start, 2026-12-27   | Resultful | Resultful below 5 s | Full p50 ms | Full p95 ms | Maximum ms | HTTP / cap  |
| ------------------------------ | ----------------------- | --------- | ------------------- | ----------: | ----------: | ---------: | ----------- |
| [1](source-windows-v1-w1.json) | 20:40:45.600            | 30/30     | 29/30 (96.7%)       |       2,862 |       4,463 |      5,774 | 55/100      |
| [2](source-windows-v1-w2.json) | 20:46:05.130            | 30/30     | 30/30 (100%)        |       2,823 |       4,474 |      4,689 | 54/100      |
| [3](source-windows-v1-w3.json) | 20:51:23.475            | 30/30     | 30/30 (100%)        |       3,072 |       4,677 |      4,681 | 56/100      |
| Pooled                         | Three clustered windows | **90/90** | **89/90 (98.9%)**   |   **2,979** |   **4,474** |  **5,774** | **165/300** |

Actual starts were **319.530 and 318.345 seconds apart**. The final window finished at 20:52:52.343 UTC, an observation span of about twelve minutes on Windows x64 / Node 24.22.0. No cross-day/hour/network coverage is implied. Excluding-pacing pooled p95 was 1,819 ms, a secondary metric. All HTTP budgets were respected, with zero network failures/rejections and peak concurrency one per process.

First repetitions returned **29/30 below five seconds**, p95 4,689 ms, maximum 5,774 ms. Later repetitions returned **60/60**, p95 3,327 ms, maximum 3,377 ms. Every window's full p95 met the threshold, but one individual request exceeded it. This is **98.9% observed consistency**, not universal sub-five-second behavior.

## Provider-source effect

Each window returned **20 Marginalia / ten Bing winning calls**, with **158 Marginalia / 100 Bing returned items**. Across all windows this is **60/90 Marginalia (66.7%) and 30/90 Bing (33.3%)**, with **474 / 300 items**, respectively. Items count repeat appearances, not unique documents. The observed DDG challenge → Bing-before-Marginalia path occurred once per window, three times total.

| Window's first call, q001/repetition 1 | Full duration ms | Winning provider | Returned items | Observed path                |
| -------------------------------------- | ---------------: | ---------------- | -------------: | ---------------------------- |
| 1                                      |        **2,609** | Bing             |             10 | DDG challenge → Bing success |
| 2                                      |        **2,137** | Bing             |             10 | DDG challenge → Bing success |
| 3                                      |        **3,080** | Bing             |             10 | DDG challenge → Bing success |

All three initial calls were below five seconds, with no Marginalia invocation or fabricated skip record. q001's later six calls all returned Marginalia results: configured preference resumed rather than remaining demoted. First repetitions as a whole used 18 Marginalia /12 Bing calls; repetition two and three each used 21/9. These source counts refer to actual positive provider attempts, not local cache/backoff records.

| Query | Prior #288 winning calls, Marginalia / Bing | Current winning calls, Marginalia / Bing | Current returned items, Marginalia / Bing |
| ----- | ------------------------------------------- | ---------------------------------------- | ----------------------------------------- |
| q001  | 8 / 1                                       | **6 / 3**                                | 60 / 30                                   |
| q002  | 0 / 9                                       | 0 / 9                                    | 0 / 90                                    |
| q003  | 9 / 0                                       | 9 / 0                                    | 90 / 0                                    |
| q004  | 9 / 0                                       | 9 / 0                                    | 45 / 0                                    |
| q005  | 9 / 0                                       | 9 / 0                                    | 90 / 0                                    |
| q006  | 0 / 9                                       | 0 / 9                                    | 0 / 90                                    |
| q007  | 9 / 0                                       | 9 / 0                                    | 90 / 0                                    |
| q008  | 0 / 9                                       | 0 / 9                                    | 0 / 90                                    |
| q009  | 9 / 0                                       | 9 / 0                                    | 90 / 0                                    |
| q010  | 9 / 0                                       | 9 / 0                                    | 9 / 0                                     |

The earlier [#288 three-window sample](time-windows-v1.md) had 62 Marginalia /28 Bing calls (68.9%/31.1%), 494/271 returned items, and first-q001 source choices Bing/Marginalia/Marginalia. Its first-call durations were 6,327/3,678/3,677 ms. The current difference in provider-winning counts is confined to q001: two more Bing and two fewer Marginalia calls, about **+2.2 percentage points of Bing share**. The [#290 single new-order window](challenge-recovery-v1.md) had the same 20/10 winning-call mix as each current window, but 158/91 items. Item counts changed with live upstream responses; they are not a controlled quality or code-effect estimate. No relevance, distinct-domain diversity, URL overlap or independent-index coverage equivalence is established, and uncalled Marginalia responses are unknown.

## Remaining latency exceedance and interpretation

The sole exceedance was **window one, q002/repetition one: 5,774 ms**, with ten Bing results. DDG was already in local backoff. Marginalia returned a legitimate empty response in **2,018 ms**, including a 1,001-ms requested wait and two transports; Bing succeeded in **734 ms**. Measured pacing added **3,022 ms**, leaving 2,752 ms excluding pacing. Bing phases included 120-ms URL/DNS validation, 364-ms connection/headers, 227-ms body and 24-ms parsing; phase nesting/overlap is retained rather than assumed additive. This ordinary post-challenge-history Marginalia-empty → Bing chain does not use the request-local promotion. It remains the next concrete tail concern; no resultless run was omitted.

DDG had three live challenges and 87 backoff records. Marginalia had **69 actual invocations**: 60 positive and nine live empty, with another **18 exact-empty hits**, six per window; there were no Marginalia errors/backoffs. Bing's 30 actual invocations all returned results. Provider invocations and 165 HTTP hops differ because wait continuations/redirects can issue additional requests. Live Bing-empty/error/filtered recovery was not observed; existing deterministic routing tests cover those outcomes.

The earlier #288 sample also had **89/90 below five seconds**: **the pooled success rate did not improve in this comparison**. Its p50/p95/max were 2,831/4,530/6,327 ms, versus 2,979/4,474/5,774 now. The median increased while tail values decreased slightly; upstream conditions, cache state and clustered time-dependent sampling prevent treating these differences as causal code gains. The narrower finding is that the new first-call route was used three times, all below the threshold, with its expected provider preference effect visible. This is not a sustained SLO, an independent-trial confidence interval or a guarantee for later fallback chains. Historical 90- and 30-search samples remain separate from the current denominator.

## Verification and reproduction

Build, offline source-attribution/resultless/mismatch/strict-threshold fixtures, independently recomputed raw counts/percentiles, every query/repetition, source ledgers, UTC spacing and provenance hashes passed. Formatting and whitespace checks apply to this evidence-only increment; product tests were not newly rerun locally. Branch CI is recorded separately. No new dependency or product configuration change was introduced.

Recompute the retained summary with `python -B evals/providers/source-windows-v1-analyze.py`, then check it with `python -B evals/providers/source-windows-v1-verify.py`. Raw receipts contain public query IDs, allowlisted phases, counts and hashes, excluding raw queries/results, credentials and private paths. Future live observations require a new bounded protocol and new output filenames; the CLI refuses existing output files. Agent recommendation: investigate the q002-style ordinary Marginalia-empty → Bing tail with explicit source/coverage tradeoffs before claiming broader consistency, and use wider day/hour/network sampling for sustained-performance assessment. No new gate or permanent sampling rule is adopted.
