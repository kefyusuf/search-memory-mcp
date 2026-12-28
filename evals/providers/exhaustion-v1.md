# Provider-empty and continuation exhaustion — issue #306

Source: user request after merging #305 at `b8bdcaf`.

## Prespecified diagnosis

One fixed metadata-only investigation, **maximum 12 free HTTP transport attempts** including redirects, no paid API/model call. q005/q007 are taken unchanged from `wider-repeat-v1.jsonl`, with their explicit English locale/header. Bing request order is q005 encoded-space, q007 form-space, q005 form-space, q007 encoded-space: the `q` value must decode identically, no market/header/identity change. This small reverse-order parameter observation can reveal structure differences, not establish broad causal availability or relevance.

Then inspect the normal Marginalia initial/one-shot continuation for q005/q007, respecting the parsed same-origin upstream wait and original 2,500-ms owned deadline. Requests are sequential and explicitly paced at least 1,500 ms between diagnostic page starts; continuation may therefore wait longer than production's requested minimum. This is structure/state diagnosis, not native latency evidence. Stop further calls to a provider after any challenge, unrecognized response, HTTP/transport error or Retry-After; record skips rather than rotate identity, repeat a challenge or shorten cooldown.

Retain only query IDs, variant/phase, status/classification, counts/selectors, hashes, same-query booleans and server-cookie presence counts. Never export raw HTML, query/result text/URLs, header/cookie values or continuation URLs/tokens. Cookie presence is an observation, not an instruction to solve a challenge. Diagnostic headers and guarded transport match the adapter. Do not rerun to select favorable outcomes. All skipped/failed outcomes remain explicit.

Choose the product correction from the observations and deterministic tests, preserving genuine empty/challenge distinction, health/cooldown, waits, original deadlines, cancellation, request budgets, same-origin/SSRF guards and result/source honesty. Keep the earlier #304 27/30 evidence unchanged. Live diagnosis and later performance validation have separate scopes and counters.

## Diagnostic findings and correction

The retained investigation used **8/12 HTTP attempts**, zero transport failures/rejections. Both Bing encodings returned ten parsed results for each fixed query, with matching query input and no active verification form. No encoding repair is justified. Marginalia initially sent zero cookies, requested a same-query one-second continuation and returned results for both queries; a cookie appeared only after the successful continuation. This does not establish missing initial state as the earlier challenge's cause. Raw pages/state values were never saved. The underlying sporadic empty/challenge cause remains unproven; no cookie jar, request variant or identity change is introduced.

Instead, add **at most one same-URL/header Bing retry after a structurally validated clean empty**, waiting 250 ms inside the original shared 15,000-ms logical-call deadline. Two genuine empties still return empty. Positive results, challenge/unrecognized pages, HTTP/transport errors, any Retry-After hint, caller cancellation and insufficient remaining delay budget do not trigger another retry. Retry errors remain errors; no error is suppressed or converted to a clean empty. A slow retry can consume the remaining original budget and delay fallback; clean empty queries incur an extra request. This is a bounded robustness proposal, not proof that every earlier empty was a transient provider defect.

`emptyRetries` is an optional nonnegative integer in sanitized phase metadata, advertised MCP schema and allowlisted RPC timing. It counts retry starts, including a start subsequently denied by the transport budget; `transportAttempts` separately counts admitted transport hops, including redirects/failures. The 250-ms internal retry delay is measured as `waitMs`, not an upstream Marginalia wait. Pacing still applies once per logical provider start, not separately to redirect/continuation/retry hops. All actual hops retain request-scoped caps and sequential guarded transport. No Marginalia wait/challenge/cooldown or outbound policy is changed.

Tests first: five new recovery/budget/cancellation tests failed before implementation. The paired paced exhaustion fixture retains identical upstream response sequences: old single-empty Bing proceeds to a Marginalia challenge and returns no result at 3,000 ms; the new invocation returns a Bing result at 3,250 ms after its one clean-empty retry, without calling the pending continuation. Positive, repeated-empty, blocked/unknown/error/Retry-After, deadline, cancellation and quota controls remain explicit. Serialized SDK schema, counter isolation/privacy and RPC allowlisting are covered. Full suite **1,378 passed, three skipped**; qualification **22 passed**. Build/typechecks/lint/format passed. Initial fixture failures reused consumed Response objects; each actual HTTP response now has its own fixture body and one owned DOM.

## Prespecified validation panel

One fresh-process, unchanged ten-query `wider-repeat-v1.jsonl` panel, three repetitions, default DDG/Marginalia/Bing fallback, concurrency one, **1,500-ms pacing per logical start**, at most **100 free HTTP attempts** including retries/redirects/continuations. No paid API/model call, forced query selection, favorable rerun, shortened wait/deadline/pacing or cooldown bypass. Commit product/protocol/analysis and freeze source/build/dependency/corpus identity before execution; finish local checks and avoid overlapping manually launched builds/tests. Main-merge workflows are completed before the panel.

Preserve all 30 runs, every resultless/slow/error/cache/backoff/deferred/resumed observation, retry starts and outcomes, actual HTTP/phase/source counts, all three q002 paths/headroom and first/later repetitions. Primary success is resultful completion **strictly below 5,000 ms including pacing**; nearest-rank percentiles include every run. Keep the earlier #304 27/30 and #302 90/90 cohorts separate. Diagnostics are not latency evidence. Zero live retry exposure, if observed, must remain explicit. Older receipts lack the additive retry counter; no exact validation-cache-hit or wire-level timing counter is inferred. One unpaired single-network snapshot does not establish causal gains, relevance equivalence, sustained/cross-day consistency or independent-trial confidence. Native model/client inference is not newly qualified.

## Retained validation observations

**30/30 resultful and 30/30 (100.0%) resultful strictly below five seconds**, p50 3293 ms, p95 3502 ms, maximum 3514 ms. q002 3/3 below five seconds. Network `{"failures": 0, "peakConcurrency": 1, "rejected": 0, "requests": 60}`; diagnostic traffic is separate (8 requests). Zero paid execution and exactly one validation invocation. UTC: 2026-12-28T08:00:49.804Z to 2026-12-28T08:02:28.321Z.

| q002 repetition | Total ms | Headroom to 5,000 ms | Pacing ms | Source | Path                                                         |
| --------------- | -------: | -------------------: | --------: | ------ | ------------------------------------------------------------ |
| 1               |     3514 |                 1486 |      3020 | bing   | duckduckgo:backoff:0 → marginalia:deferred:318 → bing:ok:175 |
| 2               |     3280 |                 1720 |      3019 | bing   | duckduckgo:backoff:0 → marginalia:deferred:92 → bing:ok:169  |
| 3               |     3317 |                 1683 |      3014 | bing   | duckduckgo:backoff:0 → marginalia:empty:112 → bing:ok:191    |

### Clean-empty retry exposure

Retry starts **0**, invocation records 0, resultful after retry 0, still empty 0, error after retry 0.

| Query / repeat         | Final status | Duration ms | Empty retry starts | Transport hops | Retry wait phase ms |
| ---------------------- | ------------ | ----------: | -----------------: | -------------: | ------------------: |
| No live retry exposure | —            |           — |                  0 |              — |                   — |

### Sources, state and all-run denominators

Provider wins/items: `{"returnedItems": {"bing": 297}, "winningCalls": {"bing": 30}}`. These are not URL/domain diversity or relevance measurements.

| Provider   | Logical initial calls | Error | Backoff | Query cached-empty | Deferred | Resumed | HTTP hops |
| ---------- | --------------------: | ----: | ------: | -----------------: | -------: | ------: | --------: |
| duckduckgo |                     1 |     1 |      29 |                  0 |        0 |       0 |         1 |
| marginalia |                    29 |     0 |       0 |                  0 |       28 |       0 |        29 |
| bing       |                    30 |     0 |       0 |                  0 |        0 |       0 |        30 |

firstRepetition: 10/10 resultful below five seconds, p50 3327 ms, p95 3514 ms, maximum 3514 ms.

laterRepetitions: 20/20 resultful below five seconds, p50 3284 ms, p95 3317 ms, maximum 3367 ms.

### Every adverse observation

| Query / repeat | Total ms | Results | Source |
| -------------- | -------: | ------: | ------ |
| None           |        — |       — | —      |

### Separate historical comparisons

| Cohort                        | Resultful | Resultful <5s | p50 ms | p95 ms | Maximum ms |
| ----------------------------- | --------: | ------------: | -----: | -----: | ---------: |
| #304 previous long-wait panel |     27/30 |         27/30 |   1677 |   3388 |       3530 |
| #302 earlier repeated windows |     90/90 |         90/90 |   2838 |   4463 |       4653 |

The [raw validation receipt](exhaustion-v1.json), [summary](exhaustion-v1-summary.json) and [diagnosis](exhaustion-v1-diagnostic.json) preserve their separate scopes. All query/repetition/source/health/cache/deferred/resumed and transport-bearing phase observations are retained. Old receipts lack the additive retry counter; a missing older field is not failed retry exposure.

## Interpretation and verification

Bing returned results on every initial validation request: **zero live retries occurred**. The new protection did not cause this panel's 30/30 outcome, and no live-recovery or source/relevance equivalence claim follows. Its ability to avoid an empty-Bing → Marginalia-challenge exhaustion is demonstrated only by the controlled paired fixture. The earlier 27/30 adverse panel remains unchanged. Encoding/cookie hypotheses were not confirmed, and the underlying sporadic upstream empty/challenge cause remains unresolved. No additional live rerun was chosen to force exposure.

Current Marginalia has no error/backoff; 28 waits were deferred and no continuation was invoked. DDG still challenged once with 29 cooldown skips. All 30 winners are Bing, retaining the earlier handoff source-preference tradeoff. The higher 60-request count and 3,293-ms median versus the adverse panel's 36 requests/1,677 ms reflect 29 active Marginalia logical calls rather than its previous 25 backoff records; they do not measure retry overhead because retry exposure is zero. q002's first 3,514-ms result retains 1,486-ms headroom; later calls are 3,280/3,317 ms and do more work than the earlier cooldown skips.

Product/protocol/analysis were committed at `4ecfbea` before validation. All local checks and main-merge CI/CodeQL/Docker workflows completed first; 374 frozen source/build/dependency/corpus hashes remained unchanged. Independent verification recomputes strict all-run/query/repetition/source/state/phase/retry outcome counts, separate historical cohorts and SHA-256 provenance. SDK serialized schema, RPC redaction and integer counter tests passed; native paid model/client inference was not newly qualified.

Offline: `python -B evals/providers/exhaustion-v1-analyze.py`, `npx --no-install biome format --write evals/providers/exhaustion-v1-summary.json`, then `node evals/providers/exhaustion-v1-verify.mjs`. Provenance verification requires the frozen build/dependencies and canonical JSON bytes. One unpaired single-network window cannot establish causal availability/speedup, sustained/cross-day SLO or independent-trial confidence. Broader consistency and genuine challenge/cooldown coverage remain open in #246.
