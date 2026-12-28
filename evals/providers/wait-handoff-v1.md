# Marginalia wait-aware fallback — issue #296

## Scope and eligibility

Source: the user's request after merging #295. [The preceding transport observation](idle-reuse-v1.md) retained a 5,768-ms q002 call despite a 247-ms Bing span: Marginalia's 2,515-ms failure and about three seconds of unchanged benchmark pacing remained critical. Retention alone cannot bound a full 2.5-second Marginalia attempt plus three seconds pacing below five seconds.

Fallback now has an optional request-local wait capability. It is used only for closed Marginalia when a later configured, closed Bing is available in the remaining queue. Existing half-open deferral, prior same-call DDG challenge recovery, ordinary providers, aggregate execution, exact-empty reuse and configured relative order of other providers remain intact. No query IDs, language shortcuts, speculative parallel HTTP or provider insertion are used. Cache-disabled/shared-hosted providers receive the capability without acquiring a shared query cache.

After consuming a structurally recognized, same-origin wait page, Marginalia keeps the ordinary immediate budget failure if the requested wait cannot fit the existing 2,500-ms budget at all. Otherwise, if honoring it would leave **less than 1,000 ms for continuation**, the optional mode yields a one-shot continuation. One second is an **agent implementation choice**, not an industry standard or promised SLO. Short/fast waits with sufficient headroom retain normal Marginalia preference.

The initial segment is honestly reported as **`deferred`**, with numeric `requestedWaitMs`; it is neither an empty result nor an outage and does not poison health or negative cache. The budget timer is cleared and the consumed response retains no in-flight continuation request. Bing is then tried. If another eligible source supplies usable results, the continuation is not called. If Bing fails, is empty or filters to zero, the same request-bound continuation is queued immediately after Bing. Its URL remains internal and cannot be resumed twice.

## Wait, deadline and source tradeoffs

Resumption never fetches before the upstream requested not-before time; remaining sleeps round upward. There is no new initial query or early continuation/challenge bypass. Both original and resumption caller signals remain authoritative, URL/socket validation and redirect/body policies remain unchanged, and a repeated wait after continuation is still a genuine challenge. The optional mode does not apply to absent/open/half-open/already-tried Bing or a half-open Marginalia probe.

**The provider wall-clock budget semantics change only on handoff.** Initial Marginalia work and the entire requested wait, including time overlapped with Bing, are charged against the same 2,500-ms budget. Peer time beyond that wait is excluded; resumption receives only the remainder, never a fresh 2.5 seconds. Example: 200 ms initial work and a 2,000-ms requested wait leave 300 ms for continuation, even if Bing took four seconds. A 100-ms continuation can still succeed after that slow peer; a 1,000-ms continuation exhausts the 300-ms remainder. The Marginalia logical invocation can therefore span more than 2.5 seconds of wall time. Global caller cancellation/deadlines and Bing's own request deadline are not paused or extended.

This can replace a slow-but-otherwise-positive independent-index result with Bing. A slow/failed Bing can also worsen caller wall time; a delayed continuation may see changed upstream state. Source, relevance and result-coverage equivalence are not guaranteed. Normal short-wait Marginalia results remain preferred. A deferred unknown result is not cached, so later calls may repeat the initial fetch instead of benefiting from a previously proven empty hit. Only a validated resumed clean-empty response can populate the existing exact query/locale cache, and in-flight cache clearing still invalidates that write.

## Honest observations and compatibility

The advertised MCP output schema and privacy-preserving phase/RPC observers add `deferred`, `requestedWaitMs` and `resumed`. Text notes describe a wait handoff rather than claiming zero results. Existing failure responses keep their no-structured-content behavior. Current SDK schema validation and the tool handler are tested; this is not new native-application/model-inference qualification. Fixed-enum readers must recognize the new metadata.

Benchmark **evidence version 3** retains the explicit v2 locale contract and adds `continuation` segments plus `recovered-deferred` outcomes. A continuation is the second HTTP portion of an existing invocation, not a fresh query: **1,500-ms pacing still applies once to each logical provider start**, exactly as ordinary wait-page continuations were never independently paced. Initial deferred and resumed segments are separate records; invocation, record, continuation and HTTP-hop counts must not be conflated. Segment durations exclude peer time, while the full run duration still includes all pacing, peers and waits. Requested wait can overlap peer work and is not added again as a nonoverlapping latency phase. Summary positive-record shares are not health/outage rates; explicit deferred/resumed counts and notes remain visible.

## Deterministic verification

The initial corrected routing tests failed **nine times with nine passing** before implementation. Controls then isolate the optional handoff by disabling only that capability. With unchanged public synthetic inputs, provider latencies, 1,500-ms invocation pacing and resultful denominator, a q002-style clean-empty chain takes **5,550 ms** normally versus **3,450 ms** with handoff; the full-budget failure case takes **5,750 versus 3,450 ms**. Both complete two of two queries with the same Bing result. A resumed-positive case retains exactly 3,000 ms pacing, not a hidden omitted initial delay or an added third invocation delay.

Tests cover actual wait parsing, long and slow-initial short waits, healthy/absent/open/half-open/earlier Bing, empty/error/filtered recovery, ordinary positive Marginalia preference, aggregate coverage, one-shot continuation, original wait timing, original/resume cancellation, paused-peer budget accounting, genuine repeated challenge, health preservation, generation-safe empty caching and cache-disabled operation. Serialized MCP schema, tool text/structured output, safe phase/RPC metadata and benchmark outcomes/counts are exercised without exporting continuation URLs/tokens.

Before freezing: **1,350 tests passed, three skipped**, across 142 passed/two skipped files. Coverage: 84.15% statements, 78.71% branches, 84.86% functions, 85.69% lines. **21 qualification tests**, build, source/test type checks, lint, formatting, doctor/recovery/MCP smoke and package verification passed. No dependencies were added. Historical report files are unchanged; the version expectation was updated for v3 while all explicit locale assertions remain intact.

## Prespecified live validation

After freezing implementation and completing local checks and main-merge workflows, run **one** unchanged ten-query/three-repeat `wider-repeat-v1.jsonl` default DDG/Marginalia/Bing fallback panel, concurrency one, **1,500-ms logical-invocation pacing**, shared within-process state and **100 actual HTTP maximum**. No paid provider/model call, query/locale change, local concurrent test/build or favorable-outcome rerun. Preserve every resultless/error/empty/cache/backoff/deferred/resumed observation and phase.

Primary success remains resultful completion **strictly below 5,000 ms including pacing**, with exactly 5,000 failing. Report all-run percentiles/max, every query/repetition, source mix and q002's actual path, not just the resultful subset. If the conditional handoff does not fire, say so; deterministic evidence is not mislabeled as exercised live behavior. Keep #294's adverse single panel and #292's three windows as separate descriptive cohorts. One time-separated new window does not establish sustained SLO, causal live speedup or relevance equivalence. No new release gate or permanent sampling rule is adopted.

## Retained live observation

Executed frozen commit `df249b0eb7e8e827614968e10e394c8301b492f6`; UTC **2026-12-28 00:34:40.300–00:36:08.180**, Windows x64 / Node 24.22.0. All local checks and main-merge workflows completed before execution; no local concurrent tests/builds were launched. Exactly one invocation exited zero; no rerun was made. [Raw v3 receipt](wait-handoff-v1.json), [independent summary](wait-handoff-v1-summary.json), [all source paths and q002 phases](wait-handoff-v1-paths.json), [provenance](wait-handoff-v1-provenance.json).

| Observation  | Resultful | Resultful strictly below 5 s | Full p50 ms | Full p95 ms | Maximum ms |
| ------------ | --------- | ---------------------------- | ----------: | ----------: | ---------: |
| Repetition 1 | 10/10     | 10/10                        |       3,143 |       4,596 |      4,596 |
| Repetition 2 | 10/10     | 10/10                        |       2,740 |       3,190 |      3,190 |
| Repetition 3 | 10/10     | 10/10                        |       2,814 |       3,845 |      3,845 |
| Overall      | **30/30** | **30/30**                    |   **2,889** |   **4,463** |  **4,596** |

Excluding-pacing p95 was 2,133 ms, secondary to the unchanged including-pacing objective. Used **55/100 HTTP**, zero failures/rejections and peak concurrency one. There were 34 logical provider starts and 69 observation records: DDG had one live challenge and 29 backoffs; Marginalia had 23 actual starts (20 positive, three live empty) plus six exact-empty hits; Bing had ten positive starts. Winning sources were **20 Marginalia /ten Bing**. No resultless/slow run was omitted; none occurred in this invocation.

### Feature coverage is deterministic, not exercised live in this window

**There were zero `deferred` and zero resumed/continuation records.** The actual wait/initial-page combinations did not reach the conditional reserve threshold, so this panel did not exercise the new handoff or its source-preference tradeoff. Its successful current timings cannot be attributed to the new branch. Controlled fixtures establish the tight-budget behavior; this live observation checks normal-path coexistence and current upstream conditions only. The unchanged observed source mix does not demonstrate source equivalence when handoff fires.

| q002 repetition |   Full ms | Measured pacing ms | Excluding pacing ms | Actual path                                                            |
| --------------- | --------: | -----------------: | ------------------: | ---------------------------------------------------------------------- |
| 1               | **4,596** |              3,028 |               1,568 | DDG backoff → Marginalia live empty (1,416 ms) → Bing success (152 ms) |
| 2               | **1,696** |              1,508 |                 188 | DDG backoff → exact-empty hit → Bing success (188 ms)                  |
| 3               | **2,961** |              1,513 |               1,448 | DDG backoff → exact-empty hit → Bing success (1,448 ms)                |

The first Marginalia call honored a 1,013-ms measured wait and completed cleanly within the ordinary budget; it created a legitimate empty-cache entry. Later repeats used that entry rather than a fabricated deferred-empty result. q002's third Bing span included 257-ms URL/DNS validation, 770-ms connection/headers and 403-ms body work; these nested phases are not assumed additive. The maximum q002 run leaves only **404 ms** below the threshold, and the larger Bing span illustrates remaining upstream variability.

The previous [#294 transport panel](idle-reuse-v1.md) retained 29/30 resultful, 28/30 under five seconds, p95 4,842 ms and q002 maximum 5,768 ms, including a Marginalia failure and one resultless q006 call. Both earlier failures remain unchanged. Current clean-empty/cache availability and upstream variation differ; comparing these windows does not isolate a code effect. The earlier [#292 89/90 sample](source-windows-v1.md) remains a separate denominator. No native MCP application/model inference was run or charged in this qualification.

Independent checks recompute every overall/query/repetition/provider count, strict threshold, percentile, logical-start/continuation distinction, source winner, q002 path and frozen source/build/dependency/corpus hash. The evidence retains explicit zero live feature coverage. Agent recommendation: after review, use broader bounded time-separated observations to assess tight-wait exposure and conditional source effects; do not lower the reserve or select a rerun merely to produce a positive exercised trace. Sustained consistency and relevance equivalence remain unproven.
