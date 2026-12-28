# First-search headroom during confirmed DDG challenge cooldown — issue #318

[user] After merging #317, increase q002's first-search 298-ms margin while improving resultful fallback consistency below five seconds.

## Mechanism and tradeoffs

The retained q002 worst first repetition was 4,702 ms: 3,018-ms benchmark pacing, 1,181-ms Marginalia invocation and 503-ms Bing invocation. Existing healthy-Bing preference after a confirmed DDG challenge applied only to the challenged invocation. The following request started Marginalia again even while DDG was still cooling down from that confirmed block.

Track that cooldown's internal provenance and carry the existing preference across requests only while a configured DDG provider remains in an unexpired confirmed-challenge cooldown. Eligible closed healthy Bing can run before noncached, non-probing Marginalia. Marginalia remains available after empty/error/filtered Bing outcomes. Generic failure, Retry-After-only and expired/half-open DDG states do not gain this new priority; caller source arrays, unrelated-source order, open/probe admission, empty-cache reporting and aggregate mode retain their behavior.

No upstream wait, cooldown, rate limit, cache horizon, provider deadline, retry limit or socket/address safety check is bypassed. A real Marginalia continuation still honors its full upstream wait when needed. Historical synthetic Marginalia-wait/Bing-retry fixtures explicitly disable only the new cross-request routing preference to keep exercising their original mechanism; separate active-policy integration covers fallback, waiting and cancellation.

[agent] This is a source-priority tradeoff, not a relevance or availability-equivalence claim: healthy Bing will more often supply results that might previously have come from Marginalia. A slow/failing Bing that has not yet tripped its circuit can delay an otherwise fast Marginalia result. The unchanged Bing owned deadline and cold/slow-network risk remain. The change targets the measured healthy-peer q002 chain rather than establishing a global five-second guarantee.

## Prespecified live panel

[agent] Commit implementation/tests/protocol/analysis before execution. Finish local build/checks and freeze source/build/script/dependency/corpus identities. Exactly one fresh-process default DDG/Marginalia/Bing fallback panel, unchanged `wider-repeat-v1.jsonl`, ten alternating English/Turkish queries, three repetitions, concurrency one, 1,500-ms logical-start pacing, maximum 100 free admitted transport attempts. Admissions are not packet-level wire proof. No paid call, forced recovery, selected query, extra provider diagnosis or favorable replacement. Do not overlap manually launched builds/tests. Retain all errors, empty, slow, backoff and rejection outcomes.

Primary success is resultCount > 0 and durationMs strictly below 5,000 including pacing; exactly 5,000 and fast empty fail. Nearest-rank percentiles include all runs. Retain every query/repetition/source path, q002 first/later duration/headroom and pacing, phase/counter/health/cache/deferred/resumed/retry/timeout records, and network counts. Route signatures describe reported provider order, not an unexecuted source's result. Exact reuse/recovery counters retain their existing definitions.

Compare #316's three 30/30 strict windows separately, including their q002 first durations 4,424/3,576/4,702 ms and prior source mix. The paired fixture isolates this routing mechanism with identical provider durations and pacing; different-time live panels do not isolate causality. No relevance equivalence, independent-trial confidence, cold OS/network guarantee or sustained/cross-day SLO claim. Native MCP/model inference latency is not qualified by this provider-only executor.

## Observations

Implementation/protocol/analysis committed before traffic at `b24be0cc0a5982d8e96b4ec0f93e99d616cd29a1`, product base #317 merged at `5e58b821e1fada1cf710405ceb046a7c70094c21`. All **421 frozen source/build/script/dependency/corpus identities** remained unchanged.

**The targeted first-q002 margin increased in the retained observation; overall five-second consistency was not established.** The single panel ran **2026-12-28T19:07:58.033Z–19:09:25.382Z**: **30/30 resultful, 27/30 resultful strictly below five seconds**, p50 **2,327 ms**, p95 **9,058 ms**, maximum **10,114 ms**. First repetitions 9/10 strict; later 18/20. No outcome was excluded or replaced.

### Target q002 paths

| Panel / repeat   | Total ms | Pacing ms | Headroom below 5,000 ms | Provider path                   |
| ---------------- | -------: | --------: | ----------------------: | ------------------------------- |
| #316 window1 / 1 |     4424 |      3027 |                     576 | DDG backoff → Marginalia → Bing |
| #316 window2 / 1 |     3576 |      3003 |                    1424 | DDG backoff → Marginalia → Bing |
| #316 window3 / 1 |     4702 |      3018 |                     298 | DDG backoff → Marginalia → Bing |
| #318 current / 1 |     2132 |      1501 |                    2868 | duckduckgo backoff → bing ok    |
| #318 current / 2 |     4224 |      1504 |                     776 | duckduckgo backoff → bing ok    |
| #318 current / 3 |     2571 |      1513 |                    2429 | duckduckgo backoff → bing ok    |

Current q002: **3/3 resultful <5s**, durations **2,132 / 4,224 / 2,571 ms**. First-q002 headroom is **2,868 ms** compared descriptively with the earlier 298-ms worst first repetition (2,570-ms larger observed margin); current repeat-two headroom is only **776 ms**. Different-time live observations are not a controlled causal estimate. q002 follows the initial warmup search, not an isolated cold-network invocation.

### Controlled mechanism and eligibility

Six classification/routing regressions failed before implementation. The paired two-query fixture uses identical 1,181-ms Marginalia first-page failure, 503-ms Bing result and 1,500-ms logical-start pacing. Disabling only the new cross-request preference reproduces #317 routing: q002 **4,684 ms**, pacing 3,000 ms. Active policy: q002 **2,003 ms**, pacing 1,500 ms. Both return two resultful Bing searches; the controlled saving is **2,681 ms** (one avoided 1,181-ms invocation plus one 1,500-ms pacing interval). This is provider-benchmark mechanism evidence, not native MCP/model inference latency.

Tests retain Marginalia after later Bing clean-empty, error and filtered results; preserve generic/Retry-After-only/expired/absent-DDG eligibility and caller cancellation. A real Marginalia provider fixture after an empty preferred Bing still waits the full upstream delay before continuation. Existing half-open/probe, empty-cache, unrelated-source ordering, aggregate and same-call tests remain. Older synthetic wait/retry fixtures explicitly disable only cross-request priority to isolate their existing mechanisms.

### Observed routes and source tradeoff

**30/30 reported paths tried Bing before Marginalia; 29 were later calls with DDG already in backoff.** Selected sources were **29 Bing / one Marginalia**, returning 290/10 result items. The actual empty-Bing → Marginalia recovery returned results, preserving observed availability, but took 10,114 ms. Marginalia is still reachable; independent-index foreground exposure is lower. No source/relevance equivalence or unexecuted-Marginalia counterfactual is claimed.

| Provider   |  ok | error | empty | deferred | backoff | Cached empty | Resumed |
| ---------- | --: | ----: | ----: | -------: | ------: | -----------: | ------: |
| duckduckgo |   0 |     1 |     0 |        0 |      29 |            0 |       0 |
| marginalia |   1 |     0 |     0 |        0 |       0 |            0 |       0 |
| bing       |  29 |     0 |     1 |        0 |       0 |            0 |       0 |

Bing had two bounded clean-empty retry starts. Its 30 invocation records contain 32 admitted hops; Marginalia's one successful invocation contains two hops and a full measured 1,009-ms wait. There were no deferred/resumed continuation segments or cached-empty records in this panel: Marginalia was reached after Bing, so it used its ordinary owned-budget path.

### Every latency exceedance

| Query / repeat | Total ms | Pacing ms | Source     | Provider path durations ms                                |
| -------------- | -------: | --------: | ---------- | --------------------------------------------------------- |
| q001 / 1       |     9058 |      1504 | bing       | duckduckgo error 2939; bing ok 4614                       |
| q001 / 2       |     5472 |      1503 | bing       | duckduckgo backoff 0; bing ok 3969                        |
| q005 / 3       |    10114 |      3023 | marginalia | duckduckgo backoff 0; bing empty 4708; marginalia ok 2382 |

q001 first repetition paid a 2,939-ms DDG challenge response and 4,614-ms Bing invocation. q001 repetition two reused prevalidation but still spent 3,795 ms in Bing connect/headers. q005 repetition three spent 4,708 ms in clean-empty Bing with retry, then 2,382 ms in Marginalia including its required wait; pacing was 3,023 ms. These tails remain, including the source-priority tradeoff of paying Bing before an otherwise available Marginalia result. The latter unexecuted-order timing is unknown; no matched live regression or gain is inferred.

### Phase/counter and admission evidence

Network **35/100 free admitted attempts**, zero transport failures/rejections, peak concurrency one, no paid call or extra provider diagnosis. Zero transport failures does not mean zero semantic errors: the DDG challenge and Bing clean-empty outcomes remain. Exact counters: Bing 29 positive-prevalidation hits including 20 at age 10–30 s; Marginalia one ordinary hit; no low-history avoided-trip condition or prevalidation timer expiry.

| Bing phase          | Observations | p50 ms | p95 ms | Maximum ms |
| ------------------- | -----------: | -----: | -----: | ---------: |
| urlValidationMs     |           30 |      0 |    931 |       1588 |
| dns4Ms              |            3 |    931 |   1588 |       1588 |
| dns6Ms              |            3 |    931 |   1588 |       1588 |
| socketLookupMs      |            1 |    642 |    642 |        642 |
| connectAndHeadersMs |           30 |    721 |   2984 |       3795 |
| bodyMs              |           30 |     71 |    386 |        947 |
| parseMs             |           30 |     25 |     60 |         63 |
| waitMs              |            2 |    252 |    257 |        257 |

Three Bing invocation records observed precheck DNS, 27 had near-zero prevalidation without DNS, one observed socket DNS. Reuse counts can mix fresh and reused hops within one invocation. Missing phases are not zero, and DNS/socket durations overlap URL/connect/header phases; do not add them twice.

### Separate historical panels and verification

| Panel        | Resultful | Resultful <5s | p95 ms | Maximum ms | Selected sources              |
| ------------ | --------: | ------------: | -----: | ---------: | ----------------------------- |
| #316 window1 |     30/30 |         30/30 |   3626 |       4424 | {"bing": 27, "marginalia": 3} |
| #316 window2 |     30/30 |         30/30 |   3576 |       3660 | {"bing": 27, "marginalia": 3} |
| #316 window3 |     30/30 |         30/30 |   4365 |       4702 | {"bing": 25, "marginalia": 5} |

Historical 90/90 strict and the current 27/30 are kept as separate denominators. The first-q002 targeted gain and matched fixture do not prove broader SLO improvement across network conditions; first-search DDG/Bing and empty-Bing/Marginalia tails remain open.

Full local suite **1,419 passed / three skipped**; qualification **26 passed**; build, source/test typechecks, lint, formatting and whitespace checks passed. An unchanged HTTP-drain test initially hit its releaseRequest startup race; isolated and full reruns passed. Initial build-dependent evaluation checks were rerun after the normal build prerequisite. No unrelated lifecycle implementation was changed. Python/independent Node route/fallback/boundary/empty/retained-baseline fixtures and every emitted current/historical outcome/route/source/phase/state/counter reduction passed; **421 frozen identities and 12 evidence hashes** verified. PR CI is tracked separately.

[agent] Follow-up recommendation: measure this priority across different times and source outcomes before claiming sustained improvement; prioritize the retained DDG/Bing headers and clean-empty Bing → Marginalia tail with explicit source/availability tradeoffs. Broader consistency remains open in #246.
