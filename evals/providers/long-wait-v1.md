# First-use margin through long-wait handoff — issue #304

Source: user request after merging #303 at `636b5199432ca124946b78a59f3564374fd82a75`.

## Change and source tradeoff

The existing request-local wait handoff now applies to validated Marginalia waits **at least 1,000 ms**, in addition to the existing tight-owned-budget criterion. The 1,000-ms continuation reserve is retained. Only fallback execution with a later configured closed Bing may enable this capability; direct/aggregate execution, absent/earlier/open/half-open Bing and an already half-open Marginalia probe retain ordinary behavior. Sub-second waits retain ordinary preference unless already eligible under the tight-budget rule. A wait that cannot fit the original 2,500-ms owned budget still fails before handoff.

This is an explicit **first-success source-preference tradeoff**: Bing, or an intervening configured alternative before the queued continuation, can now return results before Marginalia even when its continuation could have results. No source/relevance equivalence is claimed. A slow Bing may still be worse than waiting for a positive Marginalia continuation; its existing deadline is unchanged. This proposal reduces the measured empty-wait critical path, not every upstream/network tail.

Empty/error/filtered Bing still resumes the same one-shot same-origin continuation no earlier than the upstream wait, with original cancellation and only remaining owned budget. Peer time beyond the requested wait is excluded exactly as before; there is no fresh 2.5-second reset. An uncalled continuation retains no in-flight HTTP/timer and does not create a query-empty entry or health failure. As a result, unvalidated empty outcomes cannot accelerate later queries: repeated calls may now do more work than the previous query cached-empty path. No hidden negative cache, speculative concurrent/background HTTP, shorter timeout, shorter pacing, identity rotation or challenge bypass is introduced.

## Controlled verification

Six tests failed before implementation. The updated wait-handoff suite has 32 passing tests, including exact 1,000-ms admission, a 999-ms control, direct/aggregate/eligibility controls, health/cache boundaries and empty/error/filtered Bing recovery at the original 1,200-ms not-before point (200-ms initial work plus 1,000-ms wait).

A paired deterministic first-use q002-style chain keeps the same fixture Bing result, resultful denominator and 1,500-ms pacing per logical start: **4,550 → 3,450 ms**, increasing headroom from **450 → 1,550 ms**. Existing longer-wait controls remain **5,550/5,750 → 3,450 ms**. These fixtures isolate the route change; a later unpaired live panel does not establish causal savings or real-result equivalence.

Full built suite: **1,365 passed, three skipped**; qualification **21 passed**. Build, source/test typechecks, lint and formatting passed. Existing cancellation, cache-generation invalidation, owned-budget, output-schema and transport protection regressions remain covered. No dependency, client schema or security transport change is required.

## Prespecified live protocol

One fresh-process invocation, unchanged `wider-repeat-v1.jsonl` ten-query panel (five English/five Turkish), three repetitions, DDG/Marginalia/Bing fallback, concurrency one, 1,500-ms logical-start pacing, at most **100 actual free HTTP attempts**. No paid API/model call, forced query selection, favorable rerun or timeout/wait/pacing change. Commit product/protocol/analysis and freeze source/build/dependency/corpus identity before execution; complete main-merge workflows and local checks first, and avoid overlapping manually launched tests/builds.

Retain all 30 searches, resultless/slow/errors, source/query-cache/health/deferred/resumed state and per-invocation transport phases. Primary success is resultful completion **strictly below 5,000 ms including pacing**, with nearest-rank percentiles over all runs. Report all three q002 paths, first-call headroom, overall/first/later denominators, source/HTTP/cache shifts and every adverse observation. Keep #302's earlier 90 separate. Native metadata is not exact validation-cache-hit or wire-level scheduling telemetry. One single-network time window cannot prove causal live gain, sustained/cross-day/region consistency, independent-trial confidence or relevance equivalence.

## Retained live observations

**27/30 resultful, 27/30 (90.0%) resultful strictly below five seconds**; p50 1677 ms, p95 3388 ms, maximum 3530 ms. q002: 3/3 below five seconds, max 3530 ms. Network: `{"failures": 0, "peakConcurrency": 1, "rejected": 0, "requests": 36}`. Zero paid API/model calls; exactly one retained invocation. UTC: 2026-12-28T07:09:17.805Z to 2026-12-28T07:10:15.436Z.

| q002 repeat | Total ms | Headroom to 5,000 ms | Pacing ms | Results | Source | Attempt path                                                 |
| ----------- | -------: | -------------------: | --------: | ------: | ------ | ------------------------------------------------------------ |
| 1           |     3530 |                 1470 |      3020 |      10 | bing   | duckduckgo:backoff:0 → marginalia:deferred:316 → bing:ok:195 |
| 2           |     1665 |                 3335 |      1502 |      10 | bing   | duckduckgo:backoff:0 → marginalia:backoff:0 → bing:ok:163    |
| 3           |     1731 |                 3269 |      1502 |      10 | bing   | duckduckgo:backoff:0 → marginalia:backoff:0 → bing:ok:228    |

### Source, repetition and request cost

Current provider wins/items: `{"returnedItems": {"bing": 267}, "winningCalls": {"bing": 27, "none": 3}}`. Previous #302: `{"returnedItems": {"bing": 279, "marginalia": 474}, "winningCalls": {"bing": 30, "marginalia": 60}}` across 90 searches. These are provider/item counts, not unique URLs/domains or relevance.

| Cohort                          | Resultful <5s | p50 ms | p95 ms | Maximum ms |
| ------------------------------- | ------------: | -----: | -----: | ---------: |
| Current first repetition        |          9/10 |   1688 |   3530 |       3530 |
| Current later repetitions       |         18/20 |   1671 |   1711 |       1731 |
| Previous #302 first repetition  |         30/30 |   3204 |   4641 |       4653 |
| Previous #302 later repetitions |         60/60 |   2760 |   3216 |       3471 |

| Provider   | Logical initial calls | Error | Backoff records | Query cached-empty | Deferred | Resumed records | HTTP hops |
| ---------- | --------------------: | ----: | --------------: | -----------------: | -------: | --------------: | --------: |
| duckduckgo |                     1 |     1 |              29 |                  0 |        0 |               0 |         1 |
| marginalia |                     4 |     1 |              25 |                  0 |        4 |               1 |         5 |
| bing       |                    30 |     0 |               0 |                  0 |        0 |               0 |        30 |

### Every deferred event

| Query / repeat | Initial segment ms | Requested wait ms | Peer outcomes  | Final source | Resumed records | Total ms |
| -------------- | -----------------: | ----------------: | -------------- | ------------ | --------------: | -------: |
| q002 / 1       |                316 |              1000 | bing:ok:195    | bing         |               0 |     3530 |
| q003 / 1       |                 98 |              1000 | bing:ok:171    | bing         |               0 |     3289 |
| q004 / 1       |                 97 |              1000 | bing:ok:213    | bing         |               0 |     3315 |
| q005 / 1       |                119 |              1000 | bing:empty:156 | none         |               1 |     3388 |

### Every adverse observation

| Query / repeat | Total ms | Results | Source |
| -------------- | -------: | ------: | ------ |
| q005 / 1       |     3388 |       0 | none   |
| q007 / 2       |     1630 |       0 | none   |
| q007 / 3       |     1656 |       0 | none   |

Separate prior #302 cohort: 90/90 resultful, 90/90 below five seconds, p50 2838 ms, p95 4463 ms, max 4653 ms. Prior first-use q002 was 4,621/4,653/4,641 ms and later calls 1,685–1,771 ms. Preserve this denominator separately; source/health/query-cache/network differences confound the unpaired comparison.

The [raw receipt](long-wait-v1.json) and [summary](long-wait-v1-summary.json) retain all 30 paths, every query/repetition, source/error/cache/health/deferred/resumed counts, complete activation metadata and every transport-bearing Bing/Marginalia phase record. No native model/client inference was newly qualified; these are provider fallback measurements with explicit pacing.

## Verification and limits

The first q002 call completed in **3,530 ms**, leaving **1,470 ms** to five seconds versus the earlier worst observed 347 ms. It occurred before Marginalia entered cooldown, and its deferred/positive-Bing path exercises the expanded rule. This is an unpaired live observation; the deterministic fixture, rather than the live time difference, isolates the 1,100-ms route effect.

Overall **resultfulness is only 27/30**, compared with the separate earlier 90/90 cohort. q005/repetition one received empty Bing followed by a resumed Marginalia challenge; q007/repetitions two and three received empty Bing while Marginalia was in legitimate challenge cooldown. These three fast resultless searches fail the primary success indicator. Zero transport failures does not mean zero provider/application errors. The challenge is retained as a genuine error, never cached empty or suppressed to improve the score.

The 1,677-ms median, later q002 times (1,665/1,731 ms), 36 HTTP attempts and 27 Bing/zero Marginalia wins reflect **25 Marginalia backoff records**, not proof of cheaper healthy-repeat execution or source/relevance equivalence. Unlike the previous later q002 calls, these calls skipped Marginalia for cooldown rather than query cached-empty state. One resumed execution segment occurred and ended in a challenge; it is not successful continuation coverage. The initial q002 margin objective improved, while overall resultful reliability remains unproven and did not match the earlier sample in this panel. Prioritize Bing-empty coverage and challenge/cooldown resilience without bypassing waits/blocks or shortening cooldown.

Main-merge Docker attempt one spent about twelve minutes in repository fetch; the cancellation reached the next preparation step after fetch completed. The same-commit workflow's second attempt completed successfully before the panel. Its first image log was retained privately; this retry was unrelated to product or test failures. No live rerun was performed after the adverse panel.

Product/protocol/analysis were committed before execution; source/build/dependency/corpus identities were frozen and verified unchanged afterward. All local checks and merge workflows completed before the live panel; no local build/test was overlapped with it. Independent Node verification recomputes strict statistics/query/repetition/source/provider/phase counts, the separate historical cohort and every SHA-256 provenance hash. Offline round-trip analysis used historical metadata, not extra live calls.

Offline: `python -B evals/providers/long-wait-v1-analyze.py`, `npx --no-install biome format --write evals/providers/long-wait-v1-summary.json`, then `node evals/providers/long-wait-v1-verify.mjs`. Hash verification requires the frozen build/dependencies and canonical JSON bytes.

The fixed-pacing fixture isolates 1,100 ms of route savings with identical synthetic Bing results. Real source, query-cache and request-cost shifts must be assessed alongside first-use margin; a faster first call does not imply every repetition or median improved. An uncalled Marginalia continuation is neither a validated empty nor proof of source/relevance equivalence. Slow Bing can still hurt the expanded path, and unobserved resumed branches require controlled coverage. One unpaired single-network panel does not establish causal live gains, sustained/cross-day/region consistency or independent-trial confidence. The broader five-second objective remains open in #246.
