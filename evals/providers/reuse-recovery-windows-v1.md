# Time-separated Bing reuse and recovery observations — issue #316

[user] After merging #315, measure the 30-second positive-prevalidation horizon and backoff correction at separate times, including result availability and resultful fallback completion below five seconds.

## Prespecified protocol

[agent] Exactly three fresh-process windows starting at least 300 seconds apart. Each uses unchanged `wider-repeat-v1.jsonl`: ten alternating English/Turkish queries, three repetitions, default DDG/Marginalia/Bing fallback, concurrency one, 1,500-ms logical-start pacing and maximum 100 free admitted transport attempts; maximum 300 total. Admissions include prevalidation and are not packet-level wire proof. No paid calls, selected queries, forced cache/recovery/retry exposure, extra provider diagnosis or favorable replacement. Retain all failed/empty/slow/backoff outcomes. This is a task-specific measurement protocol, not a permanent release gate.

Preserve merged #315 routing, cache horizons, non-sliding timestamps, deadlines, cooldowns, health thresholds, upstream waits, pacing, retries and URL/socket/address policy. Add only three exact scoped nonnegative safe-integer counters: `validationReuseHits`, `extendedValidationReuseHits` (actual reuse age >=10 and <30 seconds), and `recoveryTripsAvoided` (a successful closed-circuit completion with a five-attempt success rate <=40%, the former trip condition). Half-open recovery and late success during an existing open cooldown do not increment the latter. Record health observations in the same invocation timing scope. Snapshot, SDK output-schema and client RPC privacy allowlists must agree; no raw URL/query/address/header/cookie value is added.

Commit instrumentation/protocol/analysis and complete local build/tests/fixtures before traffic. Freeze source/build/script/dependency/corpus identities. Do not overlap windows or manually launched builds/tests. Provider health, prevalidation and query-cache state reset per process, shared within each window; OS/network/upstream state is uncontrolled. q002 follows q001 rather than representing an isolated cold-network request.

Primary success: resultCount > 0 and durationMs **strictly below 5,000 ms including pacing**. Exactly 5,000 and fast resultless fail. Nearest-rank percentiles include all searches, including fast backoff outcomes. Retain per-window and pooled 90-run metrics, first/later/locale/query/repetition/source outcomes, all q002 paths, adverse searches, phase/provider/cache/deferred/resumed/retry/timeout states and admission/failure/rejection counts. Budget rejections are adverse data, not a reason to replace a window.

For exact extended-reuse/recovery records, retain provider start/finish UTC, query/repetition/window, counts, provider phases/outcome, selected source and final resultfulness/duration. Finish UTC is **counter observation time**, not exact cache-decision or socket dispatch time. Reuse counts include hops/retries and may coexist with DNS within the same invocation; extended hits are a subset of all hits. A hit confirms a reused local precheck, not a successful HTTP response, proven connection reuse or the duration/outcome of an unexecuted DNS lookup. An avoided local trip condition is not an independent global recovery: adjacent successful completions can both meet the old rule, although the old policy might not have admitted the later request.

Treat absent optional counters as zero only for this frozen instrumented implementation. Earlier #314 post-fix and #312 pre-fix panels have unavailable new counters, not zero exposure, and remain separate denominators. Missing phases are not zero; overlapping DNS/URL/socket/header timings are not additive. Zero natural exposure cannot trigger additional/selected queries. Conditional cohorts and different-time panels are not matched controls; no global causal speedup/availability gain, unexecuted-source/relevance equivalence, independent-trial confidence, cross-day/region or sustained SLO claim. Native MCP/model inference latency is not newly qualified.

## Observations

Instrumentation/protocol/analysis were committed before traffic at `f428608dd5dce4b0b546126dc1b54948f896385f`. Product policy is merged #315 at `3e51ac9137a12e0aec9366721f9f9438f02d4b0a`; no cache/routing/health/deadline/wait/pacing/security change was made. All **420 frozen source/build/script/dependency/corpus identities** remained unchanged.

| Window | UTC start                | UTC finish               | Resultful | Resultful <5s | p50 ms | p95 ms | Maximum ms | Admissions | Bing reuse / extended hits |
| ------ | ------------------------ | ------------------------ | --------: | ------------: | -----: | -----: | ---------: | ---------: | -------------------------: |
| 1      | 2026-12-28T17:25:34.770Z | 2026-12-28T17:27:08.947Z |     30/30 |         30/30 |   3364 |   3626 |       4424 |         55 |                    23 / 17 |
| 2      | 2026-12-28T17:31:01.932Z | 2026-12-28T17:32:37.980Z |     30/30 |         30/30 |   3331 |   3576 |       3660 |         57 |                    24 / 18 |
| 3      | 2026-12-28T17:36:46.307Z | 2026-12-28T17:38:30.995Z |     30/30 |         30/30 |   3649 |   4365 |       4702 |         55 |                    21 / 14 |

**90/90 resultful and strictly below five seconds**, p50 **3,371 ms**, p95 **4,018 ms**, maximum **4,702 ms**. First repetitions 30/30 strict (p95 4,424 ms); later repetitions 60/60 strict (p95 3,791 ms). English and Turkish cohorts each 45/45 strict. Actual start spacings **327.162 / 344.375 seconds**. There are no final adverse searches; provider errors/backoff states remain in the retained ledger.

Network: **167/300 free admitted attempts**, no transport failures or budget/concurrency rejections, peak concurrency one. No paid calls, forced/selected queries, extra provider diagnosis or favorable replacement. Main-merge CI and CodeQL passed before window one; its Docker workflow was still running at the first launch and completed before window three. Ambient OS/network/automatic-workflow activity was not isolated; manually launched builds/tests did not overlap windows.

### Exact reuse and recovery counters

| Provider   | All positive-prevalidation reuse hits | Hits at age 10–30 seconds | Low-history success trip conditions avoided |
| ---------- | ------------------------------------: | ------------------------: | ------------------------------------------: |
| duckduckgo |                                     0 |                         0 |                                           0 |
| marginalia |                                    58 |                         0 |                                           0 |
| bing       |                                    68 |                        49 |                                           0 |

Bing had **68 exact reuse decisions in 79 timed invocations**, including **49 extended-age decisions** (17/18/14 by window). Marginalia had 58 ordinary reuse decisions and no extended-age decision. All-provider totals are 126 reuse hits, 49 extended hits and zero recovery-trip conditions. This confirms local use of the longer horizon. It does **not** mean 49 DNS queries or a measured number of milliseconds were saved versus a hypothetical ten-second policy: earlier revalidation would change later observation timestamps and unexecuted lookup outcomes are unknown.

The Bing extended-hit cohort contains **49 distinct searches, 49 resultful <5s**, p50 3,357 ms, p95 3,801 ms, maximum 3,948 ms. The all-Bing-reuse cohort has 68/68 strict, p95 3,948 ms and maximum 4,702 ms. These query/time-conditioned populations are not matched controls. No global causal speedup or source/relevance equivalence follows from the association.

**No `recoveryTripsAvoided` condition occurred in any live window.** Bing returned results on every executed invocation; the low-success-history closed-circuit situation needed to exercise the fix was absent. The live backoff-correction effect remains unqualified. #314 controlled recovery tests remain separate mechanism evidence. No new queries/failures were introduced to force that condition.

### Every extended Bing reuse observation

Finish UTC is counter observation time, not the exact precheck decision or HTTP dispatch timestamp. Each row below had one extended hit, provider outcome ok and selected source Bing; all provider starts, phases, ordinary hits and counts are retained in raw/derived event ledgers.

| Window / query / repeat | Counter observation UTC  | Provider ms | Final result count | Total search ms |
| ----------------------- | ------------------------ | ----------: | -----------------: | --------------: |
| 1 / q005 / 1            | 2026-12-28T17:25:50.565Z |         439 |                 10 |            3605 |
| 1 / q006 / 1            | 2026-12-28T17:25:53.897Z |         203 |                 10 |            3332 |
| 1 / q007 / 1            | 2026-12-28T17:25:57.299Z |         274 |                 10 |            3402 |
| 1 / q008 / 1            | 2026-12-28T17:26:00.772Z |         314 |                 10 |            3473 |
| 1 / q009 / 1            | 2026-12-28T17:26:04.139Z |         218 |                 10 |            3367 |
| 1 / q005 / 2            | 2026-12-28T17:26:21.587Z |         375 |                 10 |            3518 |
| 1 / q006 / 2            | 2026-12-28T17:26:24.984Z |         215 |                 10 |            3397 |
| 1 / q007 / 2            | 2026-12-28T17:26:28.355Z |         217 |                 10 |            3371 |
| 1 / q008 / 2            | 2026-12-28T17:26:31.679Z |         191 |                 10 |            3324 |
| 1 / q009 / 2            | 2026-12-28T17:26:35.003Z |         200 |                 10 |            3324 |
| 1 / q003 / 3            | 2026-12-28T17:26:48.765Z |         211 |                 10 |            3345 |
| 1 / q004 / 3            | 2026-12-28T17:26:52.122Z |         217 |                 10 |            3357 |
| 1 / q005 / 3            | 2026-12-28T17:26:55.450Z |         203 |                 10 |            3328 |
| 1 / q006 / 3            | 2026-12-28T17:26:57.209Z |         257 |                 10 |            1759 |
| 1 / q007 / 3            | 2026-12-28T17:27:00.546Z |         191 |                 10 |            3337 |
| 1 / q008 / 3            | 2026-12-28T17:27:02.250Z |         196 |                 10 |            1704 |
| 1 / q009 / 3            | 2026-12-28T17:27:05.583Z |         180 |                 10 |            3333 |
| 2 / q004 / 1            | 2026-12-28T17:31:14.495Z |         187 |                 10 |            3333 |
| 2 / q005 / 1            | 2026-12-28T17:31:17.909Z |         242 |                 10 |            3414 |
| 2 / q006 / 1            | 2026-12-28T17:31:21.289Z |         232 |                 10 |            3380 |
| 2 / q008 / 1            | 2026-12-28T17:31:26.725Z |         198 |                 10 |            3334 |
| 2 / q009 / 1            | 2026-12-28T17:31:30.055Z |         201 |                 10 |            3331 |
| 2 / q010 / 1            | 2026-12-28T17:31:33.402Z |         204 |                 10 |            3347 |
| 2 / q004 / 2            | 2026-12-28T17:31:46.802Z |         179 |                 10 |            3327 |
| 2 / q005 / 2            | 2026-12-28T17:31:50.129Z |         197 |                 10 |            3327 |
| 2 / q006 / 2            | 2026-12-28T17:31:53.445Z |         187 |                 10 |            3316 |
| 2 / q008 / 2            | 2026-12-28T17:31:58.803Z |         169 |                 10 |            3301 |
| 2 / q009 / 2            | 2026-12-28T17:32:02.145Z |         202 |                 10 |            3342 |
| 2 / q010 / 2            | 2026-12-28T17:32:05.457Z |         190 |                 10 |            3313 |
| 2 / q004 / 3            | 2026-12-28T17:32:19.249Z |         215 |                 10 |            3378 |
| 2 / q005 / 3            | 2026-12-28T17:32:22.579Z |         189 |                 10 |            3330 |
| 2 / q006 / 3            | 2026-12-28T17:32:25.917Z |         187 |                 10 |            3337 |
| 2 / q007 / 3            | 2026-12-28T17:32:29.270Z |         199 |                 10 |            3353 |
| 2 / q008 / 3            | 2026-12-28T17:32:32.592Z |         211 |                 10 |            3322 |
| 2 / q010 / 3            | 2026-12-28T17:32:37.980Z |         182 |                 10 |            3316 |
| 3 / q004 / 1            | 2026-12-28T17:37:02.858Z |         522 |                 10 |            3804 |
| 3 / q005 / 1            | 2026-12-28T17:37:06.571Z |         374 |                 10 |            3712 |
| 3 / q006 / 1            | 2026-12-28T17:37:10.220Z |         327 |                 10 |            3649 |
| 3 / q008 / 1            | 2026-12-28T17:37:16.160Z |         422 |                 10 |            3622 |
| 3 / q003 / 2            | 2026-12-28T17:37:34.116Z |         337 |                 10 |            3624 |
| 3 / q004 / 2            | 2026-12-28T17:37:37.740Z |         401 |                 10 |            3624 |
| 3 / q005 / 2            | 2026-12-28T17:37:41.541Z |         376 |                 10 |            3801 |
| 3 / q006 / 2            | 2026-12-28T17:37:45.269Z |         356 |                 10 |            3728 |
| 3 / q008 / 2            | 2026-12-28T17:37:51.384Z |         412 |                 10 |            3716 |
| 3 / q003 / 3            | 2026-12-28T17:38:07.876Z |         277 |                 10 |            3689 |
| 3 / q004 / 3            | 2026-12-28T17:38:11.476Z |         297 |                 10 |            3600 |
| 3 / q005 / 3            | 2026-12-28T17:38:14.996Z |         330 |                 10 |            3521 |
| 3 / q006 / 3            | 2026-12-28T17:38:18.944Z |         495 |                 10 |            3948 |
| 3 / q007 / 3            | 2026-12-28T17:38:22.564Z |         390 |                 10 |            3620 |

### Bing DNS/socket/response phases

| Window | Timed invocations | Observed precheck DNS records | Exact reuse hits | Extended hits | Observed socket lookups |
| ------ | ----------------: | ----------------------------: | ---------------: | ------------: | ----------------------: |
| 1      |                27 |                             4 |               23 |            17 |                       1 |
| 2      |                27 |                             3 |               24 |            18 |                       1 |
| 3      |                25 |                             4 |               21 |            14 |                       1 |

Pooled Bing: **11 DNS-observed precheck records / 79 timed invocations**, 68 near-zero-precheck records without a DNS phase and three observed socket lookups. Exact counters independently confirm the 68 precheck reuse decisions; the phase signature alone is not proof of a connection-cache hit. Multi-hop/retry invocations could mix fresh DNS and reuse; none started a Bing retry in these windows.

| Phase               | Observations | Zero observations |     p50 ms |     p95 ms | Maximum ms |
| ------------------- | -----------: | ----------------: | ---------: | ---------: | ---------: |
| urlValidationMs     |           79 |                68 |          0 |         48 |        301 |
| dns4Ms              |           11 |                 0 |         38 |        300 |        300 |
| dns6Ms              |           11 |                 0 |         37 |        300 |        300 |
| socketLookupMs      |            3 |                 0 |         11 |         17 |         17 |
| connectAndHeadersMs |           79 |                 0 |        136 |        416 |        948 |
| bodyMs              |           79 |                 0 |         63 |        137 |        247 |
| parseMs             |           79 |                 0 |         24 |         56 |         81 |
| waitMs              |            0 |                 0 | unobserved | unobserved | unobserved |

The low current DNS/socket/header values describe these time windows. The prior #314 panel retained up to 15,004-ms Bing prevalidation, 2,428-ms socket lookup and 12,510-ms headers; a different network state prevents attributing that difference to reuse alone. Missing durations remain unobserved; DNS/socket timings overlap their enclosing validation/header durations and must not be added again.

### Source and provider states

**79 Bing / 11 Marginalia selected searches**, returning 784 Bing and 82 Marginalia result items. Window sources were 27/3, 27/3 and 25/5. Source/relevance quality was not graded. Three confirmed DDG challenges and two generic Marginalia provider errors were recovered; zero transport failures does not imply zero provider-level errors.

| Provider   |  ok | error | empty | deferred | backoff | Cached empty | Resumed |
| ---------- | --: | ----: | ----: | -------: | ------: | -----------: | ------: |
| duckduckgo |   0 |     3 |     0 |        0 |      87 |            0 |       0 |
| marginalia |  11 |     2 |     5 |       69 |       0 |            2 |       0 |
| bing       |  79 |     0 |     0 |        0 |       0 |            0 |       0 |

Marginalia requested waits were **68 × 1,000 ms and one × 2,000 ms**; all 69 were deferred, none resumed. Two cached-empty records are retained. No Bing clean-empty retry or DDG/Marginalia prevalidation timeout expiry occurred. All 87 DDG backoff records remain visible rather than removed from the success denominator.

### All q002 paths and remaining margin

| Window | Repeat | Result count | Selected source | Total ms | Headroom below 5,000 ms |
| ------ | -----: | -----------: | --------------- | -------: | ----------------------: |
| 1      |      1 |           10 | bing            |     4424 |                     576 |
| 1      |      2 |           10 | bing            |     3371 |                    1629 |
| 1      |      3 |           10 | bing            |     3398 |                    1602 |
| 2      |      1 |           10 | bing            |     3576 |                    1424 |
| 2      |      2 |           10 | bing            |     3304 |                    1696 |
| 2      |      3 |           10 | bing            |     3323 |                    1677 |
| 3      |      1 |           10 | bing            |     4702 |                     298 |
| 3      |      2 |           10 | bing            |     3778 |                    1222 |
| 3      |      3 |           10 | bing            |     3560 |                    1440 |

q002: **9/9 resultful <5s**, first repetitions **4,424 / 3,576 / 4,702 ms**. Minimum remaining margin is only **298 ms** in window three; the query follows q001 and is not an isolated cold-network search. The positive sample does not remove known cold/slow-network risks.

### Separate historical panels

| Panel         | Resultful | Resultful <5s | p95 ms | Maximum ms | New exact counters |
| ------------- | --------: | ------------: | -----: | ---------: | ------------------ |
| postFixPanel  |      2/30 |          0/30 |  21549 |      21555 | unavailable        |
| preFixWindow1 |     30/30 |         28/30 |   5660 |       6665 | unavailable        |
| preFixWindow2 |      1/30 |          0/30 |  20056 |      20657 | unavailable        |
| preFixWindow3 |     30/30 |         26/30 |   6330 |       6934 | unavailable        |

The post-fix #314 panel and three pre-fix #312 panels remain separate, including all earlier resultless/slow/backoff outcomes. Missing older reuse/recovery counters are unavailable rather than zero. Current three windows are a clustered same-day workstation/network observation, not randomized A/B evidence, independent-trial confidence or a sustained/cross-day/region SLO.

### Validation and follow-up

Before instrumentation, nine targeted native tests and the three new RPC counter cases failed. Boundary, scoping, unsafe-number/privacy filtering, half-open/open-cooldown distinctions and executor propagation now pass. Full local suite **1,407 passed / three skipped**; qualification **26 passed**; build, source/test typechecks, lint, formatting and whitespace pass. Five Python reducer tests plus independent Node exact/subset/multi-hop/cohort/boundary/missing/historical/budget fixtures pass. Every emitted current/pooled/historical reduction and spacing is independently verified, with **420 frozen SHA-256 identities and 15 evidence hashes**. PR CI status is tracked in the PR.

[agent] Recommended next work: retain natural observations across different days/representative network conditions, with special attention to q002 margin and genuine low-history-success recovery exposure. Preserve the known cold-network adverse evidence and avoid further policy tuning solely from these healthy windows. Broader availability and sustained resultful five-second consistency remain open in #246.
