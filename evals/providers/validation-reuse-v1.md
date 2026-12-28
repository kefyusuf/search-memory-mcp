# Bounded provider validation reuse — issue #300

Source: user request after merging #299 at `95893137f63f12a48d02479591540dc37912bd32`.

## Change and security boundary

Provider HTML requests opt into a per-fetcher, process-local positive origin-prevalidation cache: ten seconds from successful validation, non-sliding, at most 128 origins, insertion-order eviction. Invalid/denied/failed/aborted validation is not inserted. Each URL is still parsed and protocol/literal policy checked. General content/robots fetches retain fresh prevalidation by default. No new dependency, external cache, query/result persistence or account setting is introduced.

This is explicitly a preflight policy reuse window, **not a DNS TTL/address cache**. During the window a warm connection may continue to its already checked public peer without observing a newly changed DNS answer. Every new connection still performs the existing guarded lookup and rejects private or mixed answers; public Host/SNI/certificate semantics remain unchanged. Initial prevalidation, expiry and cache misses retain both-family checks. Manual same-origin redirects, request budgets, caller abort, response body caps and original timeouts remain in force. Cache hits do not mean the socket or upstream response is healthy; connection/header/body stalls remain possible. There is no change to provider preference, health/cooldown, wait/handoff reserve or requested upstream delay.

## Deterministic controls

Eight regression tests cover origin/fetcher isolation, default freshness, exact expiry/non-sliding hits, 128-entry eviction, denial/abort/late-DNS behavior, malformed/protocol/literal rejection, a real Undici new-socket mixed/private rebinding denial on a cached precheck, and delayed-DNS provider flows. Before implementation three of the first six tests failed; all eight pass after implementation.

A 900-ms synthetic DNS precheck is paid once on two same-origin provider HTML hops; the second pays zero precheck wait. Marginalia's real wait-page/continuation path with 900-ms DNS and the unchanged one-second upstream wait completes in **1,900 ms** inside its original 2,500-ms owned budget. Without reuse those two prechecks plus wait require 2,800 ms before other work, which cannot fit; this arithmetic is not a separate paired live measurement. Less avoidable DNS work can prevent budget-induced health failures, but the health transition itself is unchanged and actual provider challenges still trigger existing cooldowns.

Local build/typechecks/lint/format passed. Full built suite: 1,358 passed, three skipped; qualification: 21 passed. An earlier full attempt lacked build artifacts and hit sandbox hard-link/junction restrictions; the built rerun with required local filesystem permissions passed. Existing guarded lookup, default prevalidation, idle reuse, wait handoff and response-release behavior is included in the full suite.

## Prespecified live protocol

One fresh-process invocation, unchanged `wider-repeat-v1.jsonl` ten-query panel (five English/five Turkish), three repetitions, DDG/Marginalia/Bing, fallback, concurrency one, 1,500-ms pacing per logical start and at most 100 actual free HTTP attempts. No paid API/model call, favorable rerun, forced handoff, altered delay/deadline or query selection. Freeze source/build/dependency/corpus hashes and commit this protocol before execution. Finish main-merge workflows and manually launched checks before live execution; unrelated workstation/network/upstream conditions remain uncontrolled.

Retain all 30 runs, resultless/errors/slow outcomes, provider source/cache/backoff/deferred/resumed metadata and phase timings. Primary outcome is resultful completion strictly below 5,000 ms including pacing; nearest-rank percentiles include every run. Report every q002 observation, source/state and DNS/connection/body phases. Existing metadata does not explicitly label a validation-cache hit: absent DNS work with near-zero validation is compatible with reuse, not a direct cache-hit counter. Keep #298's three windows and previous cohorts separate. One same-network process does not establish a causal improvement, sustained SLO, source/relevance equivalence or cross-day/region consistency.

## Retained live result

One retained invocation: **30/30 resultful, 30/30 (100.0%) resultful strictly below five seconds**, p50 2901 ms, p95 4476 ms, maximum 4625 ms. q002: **3/3** below five seconds, p95/max 3552 ms. Network: `{"failures": 0, "peakConcurrency": 1, "rejected": 0, "requests": 54}`; zero paid API/model requests.

UTC interval: 2026-12-28T05:53:04.934Z to 2026-12-28T05:54:29.943Z. Winning sources/items: `{"returnedItems": {"bing": 97, "marginalia": 158}, "winningCalls": {"bing": 10, "marginalia": 20}}`. Activation: `{"byQuery": {}, "deferredRecords": 0, "requestedWaitHistogram": {}, "resumedExecutionSegments": 0, "resumedRecords": 0, "runsWithHandoff": 0}`. These counts do not measure URL/domain diversity or relevance.

| q002 repetition | Total ms | Pacing ms | Source | Results | Attempt path                                                           |
| --------------- | -------: | --------: | ------ | ------: | ---------------------------------------------------------------------- |
| 1               |     3552 |      3014 | bing   |      10 | duckduckgo:backoff:0 → marginalia:empty:304 → bing:ok:234              |
| 2               |     1728 |      1500 | bing   |      10 | duckduckgo:backoff:0 → marginalia:empty:0 [cached-empty] → bing:ok:227 |
| 3               |     2342 |      1512 | bing   |      10 | duckduckgo:backoff:0 → marginalia:empty:0 [cached-empty] → bing:ok:830 |

### Every adverse observation

| Query / repeat | Total ms | Results | Source |
| -------------- | -------: | ------: | ------ |
| None           |        — |       — | —      |

The [summary](validation-reuse-v1-summary.json) retains all 30 paths, each query/repetition, first versus later runs, deferred/resumed events, provider logical/segment/HTTP/cache/backoff counts and every transport-bearing Bing/Marginalia phase observation. The [raw receipt](validation-reuse-v1.json) remains the source of truth.

firstRepetition: 10/10 resultful below five seconds, p95 4625 ms, maximum 4625 ms.

laterRepetitions: 20/20 resultful below five seconds, p95 3353 ms, maximum 3378 ms.

Separate #298 cohort: 84/90 resultful, 69/90 below five seconds, p95 9754 ms, max 14742 ms. The difference is unpaired and confounded by time, upstream responses, OS/network conditions and health/source state. No causal gain or sustained five-second consistency is inferred.

## Reproduction and verification

Observed Bing segment maxima: 119 ms URL validation, 559 ms connection/headers and 117 ms body. Marginalia maxima: 17 ms validation, 776 ms connection/headers, 8 ms body and 1,015 ms requested-wait phase. These are per-phase maxima, potentially from different calls; DNS subphases overlap validation and must not be added to it. Four of ten Bing and 15 of 23 transport-bearing Marginalia invocation records had no DNS phase and at most 1 ms validation, compatible with reuse but not an explicit hit counter. Other calls revalidated after expiry. q002's first Bing segment had zero validation and no DNS phase; later segments revalidated in 19/119 ms. Its latter two Marginalia attempts were existing query-level cached-empty hits, not DNS validation hits.

Marginalia had zero errors/backoff, 20 successful calls and nine empty records (six query-cache hits). DDG still challenged once with 29 cooldown skips. No wait handoff or resumed record occurred. The 20 Marginalia / ten Bing source mix and healthier upstream responses differ from #298's error/cooldown-heavy observations, so the observed 30/30 does not establish a causal speedup. This increment directly removes redundant prevalidation work; it does not bound upstream connection/body time or shorten actual challenge cooldowns. The broader repeated five-second consistency objective remains open.

Protocol and product change were committed before execution. Frozen source/build/dependency/corpus identities remained unchanged after the panel. Build, full tests and main-merge workflows completed before live execution; PR CI starts afterward.

Offline: `python -B evals/providers/validation-reuse-v1-analyze.py`, `npx --no-install biome format --write evals/providers/validation-reuse-v1-summary.json`, then `node evals/providers/validation-reuse-v1-verify.mjs`. Independent verification checks strict all-run statistics, query/repetition/source/activation/provider/phase accounting, the separate historical cohort and all SHA-256 provenance. Hash checks require the frozen build/dependencies.
