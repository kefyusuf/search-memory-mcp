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
