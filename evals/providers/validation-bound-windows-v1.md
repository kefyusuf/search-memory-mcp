# Time-separated prevalidation-bound observations — issue #312

[user] After merging #311, measure when its one-second DDG/Marginalia prevalidation bound expires, selected source outcomes and resultful fallback consistency below five seconds.

## Prespecified protocol

[agent] Exactly three fresh-process windows starting at least 300 seconds apart: unchanged `wider-repeat-v1.jsonl`, ten queries (five English/five Turkish), three repetitions, default DDG/Marginalia/Bing fallback, concurrency one, 1,500-ms pacing per logical provider start, at most 100 free admitted transport attempts per window / 300 total. Admissions include prevalidation and are not packet-level HTTP dispatch proof. No paid calls, selected queries, forced timeout/retry exposure or favorable replacement. Retain failed/empty/slow outcomes. This is a task-specific protocol, not a permanent release gate.

Preserve #311's policy, prevalidation/total/HTTP budgets, upstream waits, health/cooldowns, cache rules, pacing and address/redirect/security checks. Add only the privacy-safe `validationTimeouts` counter at actual precheck timer expiry. Bind its request scope; late DNS, caller cancellation, slow successful HTTP and generic provider errors cannot invent an expiry. Counter starts survive opaque benchmark network errors. Export only a nonnegative safe integer through timing snapshots, the MCP output schema and the client timing allowlist; no URL/query/header/cookie value is added.

Commit instrumentation/protocol/analysis before live execution, complete local build/tests/fixtures, then freeze source/build/script/dependency/corpus identities. Do not overlap windows or manually launched tests/builds. Provider health, query-cache and prevalidation reuse reset per process, shared within each window. OS/network/upstream state is uncontrolled. q002 follows q001 and is not an isolated cold-network test.

Primary success: resultCount > 0 and durationMs **strictly below 5,000 ms including pacing**; exactly 5,000 fails, fast empty fails. Nearest-rank percentiles include all runs. Retain each 30-run window and pooled 90-run cohort, first/later groups, query/repetition/locale/source outcomes, every q002 path and adverse run, provider statuses/cache/backoff/deferred/resumed/retry/phase counts, network budgets and source result-item counts.

For each nonzero `validationTimeouts` invocation, report window/query/repetition, provider start/finish interval, finish UTC as **counter observation time** (not exact timer expiry/initial DNS start), phase timings, provider outcome, later selected source/result count/duration and strict success. Zero live exposure stays zero and cannot justify more queries. Rounded timings alone never establish timeout exposure. For this frozen instrumented implementation, an absent optional counter in a timing snapshot means zero recorded expiry; missing historical instrumentation remains **unavailable**, not zero exposure. A missing phase duration is not zero. Overlapping DNS/URL/HTTP phases are not additive.

Source effects are descriptive selected-source outcomes and downstream recovery after a timed-out invocation; no claim about an unexecuted source's availability/relevance or global causal gain. Keep #310's 30/30 post-bound panel and #308's three pre-bound windows (26/30, 26/30, 30/30) as separate denominators, without retroactively diagnosing timeout from their timing. One-workstation same-day clustered windows do not establish independent-trial confidence, cross-day/region or sustained SLO. Native MCP client/model inference latency is not qualified by this provider-only executor.

## Observations

Instrumentation/protocol/analysis were committed at `ec8efe9` before window one; product policy is the merged #311 implementation at `b1cfa662aa1ef3156336041649c17c2b6d1d3a9b`. Offline locale assertions were corrected after window one to read the actual alternating unchanged corpus (`a5c2b4c`, regression/replay fixtures `ab44cfb`); no live labels, data, policy, denominator or acceptance criteria changed and no window was replaced. All 419 frozen source/build/script/dependency/corpus identities remained unchanged. Main-merge CI, CodeQL and image qualification passed before the first window; automatic publication completed later.

| Window | UTC start                | Resultful | Resultful <5s | p50 ms | p95 ms | Maximum ms | Admissions | Timer expiries | Selected sources              |
| ------ | ------------------------ | --------: | ------------: | -----: | -----: | ---------: | ---------: | -------------: | ----------------------------- |
| 1      | 2026-12-28T13:34:48.515Z |     30/30 |         28/30 |   3770 |   5660 |       6665 |         55 |              0 | {"bing": 27, "marginalia": 3} |
| 2      | 2026-12-28T13:40:35.626Z |      1/30 |          0/30 |      0 |  20056 |      20657 |         15 |             10 | {"none": 29, "bing": 1}       |
| 3      | 2026-12-28T13:46:10.346Z |     30/30 |         26/30 |   3840 |   6330 |       6934 |         56 |              3 | {"bing": 27, "marginalia": 3} |

**Pooled: 61/90 resultful, 54/90 (60.0%) resultful strictly below five seconds**, p50 3,639 ms, p95 19,121 ms, maximum 20,657 ms. First repetitions: 21/30 resultful, 18/30 strict; later: 40/60 resultful, 36/60 strict. Both English and Turkish cohorts: 27/45 strict; resultful counts 31/45 and 30/45 respectively. Actual start spacings: 347.111 / 334.720 seconds. Total 126/300 free admitted transport attempts, 17 failures (including prevalidation-stage failures), no budget/concurrency rejections, peak one. Admission counts do not prove wire dispatch. No paid calls or additional live diagnosis/replacement occurred.

### Exact validation-bound exposure

**13 expiry records across eight distinct searches**, observed among 67 DDG/Marginalia invocations with prevalidation timing: five DDG, eight Marginalia. Window two has ten records in five searches (both providers each time); window three has three Marginalia records in three other searches. Window one has none. These are clustered events, not 13 independent query trials.

Four of the eight affected searches later selected Bing; four stayed resultless. **Zero of eight affected searches was resultful below five seconds**. The remaining 82 searches were 57/82 resultful and 54/82 strict, p95 4,808 ms and maximum 6,665 ms; that different conditional population is not a matched control. The timer bounded prevalidation to approximately 1,000–1,016 ms of observed invocation time, but did not establish overall latency/availability improvement.

Provider finish UTC below is counter observation time, not an exported exact timer firing timestamp. All observed timeout invocation statuses are error; no raw DNS answer or upstream payload was retained.

| Window / query / repeat | Provider   | Invocation start UTC     | Counter observation UTC  | Provider ms | Later selected source / count | Total search ms | Resultful <5s |
| ----------------------- | ---------- | ------------------------ | ------------------------ | ----------: | ----------------------------- | --------------: | ------------- |
| 2 / q001 / 1            | duckduckgo | 2026-12-28T13:40:35.628Z | 2026-12-28T13:40:36.638Z |        1010 | none / 0                      |           20056 | False         |
| 2 / q001 / 1            | marginalia | 2026-12-28T13:40:38.153Z | 2026-12-28T13:40:39.167Z |        1014 | none / 0                      |           20056 | False         |
| 2 / q002 / 1            | duckduckgo | 2026-12-28T13:40:57.195Z | 2026-12-28T13:40:58.210Z |        1015 | none / 0                      |           19121 | False         |
| 2 / q002 / 1            | marginalia | 2026-12-28T13:40:59.725Z | 2026-12-28T13:41:00.734Z |        1009 | none / 0                      |           19121 | False         |
| 2 / q003 / 1            | duckduckgo | 2026-12-28T13:41:16.320Z | 2026-12-28T13:41:17.321Z |        1001 | none / 0                      |           19993 | False         |
| 2 / q003 / 1            | marginalia | 2026-12-28T13:41:18.833Z | 2026-12-28T13:41:19.849Z |        1016 | none / 0                      |           19993 | False         |
| 2 / q004 / 1            | duckduckgo | 2026-12-28T13:41:36.310Z | 2026-12-28T13:41:37.323Z |        1013 | none / 0                      |           20657 | False         |
| 2 / q004 / 1            | marginalia | 2026-12-28T13:41:38.836Z | 2026-12-28T13:41:39.851Z |        1015 | none / 0                      |           20657 | False         |
| 2 / q005 / 1            | duckduckgo | 2026-12-28T13:41:56.967Z | 2026-12-28T13:41:57.967Z |        1000 | bing / 10                     |           19620 | False         |
| 2 / q005 / 1            | marginalia | 2026-12-28T13:41:59.472Z | 2026-12-28T13:42:00.474Z |        1002 | bing / 10                     |           19620 | False         |
| 3 / q007 / 3            | marginalia | 2026-12-28T13:47:47.196Z | 2026-12-28T13:47:48.203Z |        1007 | bing / 10                     |            6330 | False         |
| 3 / q008 / 3            | marginalia | 2026-12-28T13:47:53.533Z | 2026-12-28T13:47:54.549Z |        1016 | bing / 10                     |            5460 | False         |
| 3 / q009 / 3            | marginalia | 2026-12-28T13:47:58.988Z | 2026-12-28T13:47:59.989Z |        1001 | bing / 10                     |            6934 | False         |

In window two, active Bing invocations lasted 15,006 / 12,556 / 13,437 / 14,100 / 13,093 ms: four errors and one resultful response. The first included 12,769-ms URL prevalidation; later invocations also show socket/headers/body delays. This is consistent with broader DNS/connection degradation, without establishing one external root cause. DDG/Marginalia timed out earlier, but no unexecuted-source availability counterfactual is available.

All three providers emitted backoff in the next 25 window-two searches. Those 25 searches completed at rounded zero ms with no results; they are failures, not latency successes. Window-two p50 of zero is therefore not a healthy-performance result. The retained panel cannot separate environmental changes from what a different timeout policy would have done.

In window three, Marginalia expiry at q007/q008/q009 repetition three was followed by Bing results, taking 6,330 / 5,460 / 6,934 ms overall. Each had about three seconds of measured pacing plus one second of Marginalia validation plus 1,420–2,924 ms of Bing execution. In window two, two one-second prechecks plus about three seconds of pacing already consumed the five-second allowance before Bing work. These are disjoint invocation/pacing observations; overlapping DNS/URL/HTTP phases must not be added again.

### Source, health and request states

Pooled selected sources: **55 Bing / six Marginalia / 29 none**, returning 544 Bing and 37 Marginalia result items. All four post-timeout resultful searches selected Bing. This is an observed selected-source distribution, not proof of source loss/gain, relevance equivalence or what timed-out Marginalia would have returned.

| Provider   |  ok | error | empty | deferred | backoff | Cached empty | Resumed |
| ---------- | --: | ----: | ----: | -------: | ------: | -----------: | ------: |
| duckduckgo |   0 |     7 |     0 |        0 |      83 |            0 |       0 |
| marginalia |   6 |     9 |     3 |       44 |      26 |            2 |       0 |
| bing       |  55 |     4 |     0 |        0 |      25 |            0 |       0 |

All 44 deferred wait requests were 1,000 ms; no continuation resumed. Two cached-empty records are retained. No Bing empty retry started. Missing historical timeout counters remain unavailable; no duration-based retrofit is applied.

### All q002 paths

| Window | Repeat | Selected source | Result count | Total ms | Resultful <5s |
| ------ | -----: | --------------- | -----------: | -------: | ------------- |
| 1      |      1 | bing            |           10 |     5660 | False         |
| 1      |      2 | bing            |           10 |     3721 | True          |
| 1      |      3 | bing            |           10 |     3606 | True          |
| 2      |      1 | none            |            0 |    19121 | False         |
| 2      |      2 | none            |            0 |        0 | False         |
| 2      |      3 | none            |            0 |        0 | False         |
| 3      |      1 | bing            |           10 |     3575 | True          |
| 3      |      2 | bing            |           10 |     3693 | True          |
| 3      |      3 | bing            |            4 |     3589 | True          |

q002: **6/9 resultful, 5/9 strict**. First-use 1/3 strict (5,660 / 19,121 / 3,575 ms); later 4/6 strict. Window-two later zero-ms q002 paths were resultless backoff outcomes.

### Every search at or above five seconds

| Window / query / repeat | Result count | Selected source | Total ms | Pacing ms |
| ----------------------- | -----------: | --------------- | -------: | --------: |
| 1 / q001 / 1            |           10 | bing            |     6665 |      1508 |
| 1 / q002 / 1            |           10 | bing            |     5660 |      3016 |
| 2 / q001 / 1            |            0 | none            |    20056 |      3024 |
| 2 / q002 / 1            |            0 | none            |    19121 |      4541 |
| 2 / q003 / 1            |            0 | none            |    19993 |      4538 |
| 2 / q004 / 1            |            0 | none            |    20657 |      4528 |
| 2 / q005 / 1            |           10 | bing            |    19620 |      4524 |
| 3 / q006 / 3            |           10 | bing            |     5235 |      3013 |
| 3 / q007 / 3            |           10 | bing            |     6330 |      3010 |
| 3 / q008 / 3            |           10 | bing            |     5460 |      3024 |
| 3 / q009 / 3            |           10 | bing            |     6934 |      3008 |

There were seven slow resultful searches and four slow resultless searches; all 25 other adverse searches were the retained fast resultless window-two backoff paths. The derived ledger retains all 90 searches and every provider attempt, not only these adverse rows.

### Historical comparison and validation

Keep #310 post-bound 30/30 strict and #308 pre-bound 26/30, 26/30, 30/30 strict as four separate panels, without pooling historical and current denominators. Historical source distributions remain in the derived report. Their unavailable timeout instrumentation is not zero exposure. Current 28/30, 0/30, 26/30 shows that the five-second resultful objective remains inconsistent; the timer alone does not solve provider outage/transport tails.

Timeout regressions failed before instrumentation; scoped/sanitized counters, caller cancellation, late DNS, slow HTTP, opaque-budget and fallback propagation fixtures pass. Actual SDK output-schema validation and RPC privacy filtering pass. Full local suite **1,389 passed / three skipped**; qualification **23 passed**; build, source/test typechecks, lint, formatting and whitespace checks passed. Five Python reducer tests and independent Node exact-counter/historical/empty/strict-boundary/malformed-counter/corpus fixtures passed. Independent verification checks every current/pooled/historical metric, source/phase/state/event/run reduction, spacing and all 419 frozen SHA-256 identities. Evidence hashes are retained in provenance. PR CI is tracked separately in the PR.

[agent] Recommended next work: investigate Bing DNS/socket/headers tails and multi-provider backoff availability while retaining resultful success as the objective; assess any further timing/routing change with explicit source/availability tradeoffs. Do not infer a global causal speedup or loosen pacing/security/waits to improve the score. Broader reliability remains open in #246.
