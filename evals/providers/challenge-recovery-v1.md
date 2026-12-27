# Same-invocation challenge recovery — issue #290

## Routing change and tradeoffs

Source: the user's request after merging #289. The preceding [three-window observation](time-windows-v1.md) returned 90/90 results but only 89/90 strictly below five seconds. Its sole exceedance combined a DDG challenge, Marginalia wait/failure and two pacing intervals before Bing returned results in 294 ms. This motivates a narrow request-local preference change, not a claim that Bing is always faster.

Only after an actual typed DDG challenge **in the current fallback invocation**, a pending closed Marginalia is moved after a later, already configured closed Bing. Other providers retain their relative order. Existing half-open deferral remains first; open Marginalia/backoff and exact-empty hits retain their cheap admission records. No provider is inserted, caller array mutated, health history reset or parallel speculative request dispatched. Aggregate, ordinary errors/empty results, challenge-like message strings, historical DDG backoff alone and unavailable/half-open Bing keep their previous behavior. No deadline, wait duration, identity, network security or negative-cache policy changes.

Bing is eligible according to existing circuit state, not guaranteed available. If it fails, returns empty or is filtered to zero, Marginalia remains available with its existing requested wait/deadline and cancellation behavior. If Bing returns usable results, Marginalia is not called and no fictitious Marginalia attempt/health failure is emitted. **This can replace the previously preferred independent-index result with Bing results on the challenged invocation.** Result source, count and relevance are not guaranteed equivalent; a potentially unnecessary Bing request is the tradeoff. There is no relevance evaluation or claim of identical coverage. Subsequent calls resume configured preference rather than persistently demoting Marginalia.

## Deterministic evidence

The new routing regressions failed before implementation (seven failures/nine passes initially). Coverage includes same-call scope and input immutability, Bing empty/error/filtered recovery, nonchallenge/message-only behavior, absent/open/half-open Bing, existing half-open Marginalia recovery, aggregate coverage, exact-empty/open admission records, no invented providers/attempts, cancellation and health preservation. An additional open-Marginalia admission regression failed before its fix.

An explicit one-query paired fixture uses the same 500-ms DDG failure, 2,500-ms Marginalia failure, 300-ms Bing success and unchanged 1,500-ms actual-invocation pacing. Stripping only the challenge type gives **6,300 ms** (3,000 pacing); retaining the typed challenge gives **2,300 ms** (1,500 pacing). Both return one Bing result. This demonstrates the route effect under controlled conditions, not a live causal speed claim.

## Prespecified live validation

After freezing implementation and finishing local verification and merge CI, run **one** unchanged ten-query/three-repeat `wider-repeat-v1.jsonl` panel: default configured DDG/Marginalia/Bing, concurrency one, 1,500-ms actual-invocation pacing, shared health/cache state, **100 actual HTTP maximum**, no paid APIs/models and no favorable reruns. Retain every error/empty/skip/cache hit, phase and slow observation. The primary measure remains resultful completion strictly below 5,000 ms including pacing, with exactly 5,000 failing. Publish source mix and whether the new branch actually fired; do not hide relevance/source tradeoffs behind resultfulness or a changed denominator. Compare historical windows descriptively only; one new window is not a sustained SLO or a controlled live before/after experiment.

## Retained live observation

Frozen executed commit `8e9f8d876a42d6ccd75722184c4f76e0edd979a1`; UTC **2026-12-27 20:00:15.840–20:01:39.737**, Windows x64, Node 24.22.0. All merge workflows completed before execution; no manually launched verification ran during the live panel. Exactly one invocation was executed and exited zero. [Raw receipt](challenge-recovery-v1.json), [independently checked summary](challenge-recovery-v1-summary.json), [source/build/corpus provenance](challenge-recovery-v1-provenance.json).

| Observation  | Resultful / total | Resultful strictly below 5 s | Full p50 ms | Full p95 ms | Maximum ms |
| ------------ | ----------------- | ---------------------------- | ----------: | ----------: | ---------: |
| Repetition 1 | 10/10             | 10/10                        |       3,059 |       4,836 |      4,836 |
| Repetition 2 | 10/10             | 10/10                        |       2,824 |       3,301 |      3,301 |
| Repetition 3 | 10/10             | 10/10                        |       2,771 |       3,255 |      3,255 |
| Overall      | **30/30**         | **30/30**                    |   **2,824** |   **4,489** |  **4,836** |

Excluding measured pacing, p95 was 1,788 ms. There were **54/100 actual HTTP**, zero network failures/rejections and peak concurrency one. DDG had one live challenge (394 ms) and 29 backoff records. Marginalia had 29 records: 23 actual invocations (20 positive, three live empty), six exact-empty hits and no errors. Bing had ten actual invocations, all positive, maximum 428 ms. No slow or resultless observation was omitted; none occurred in this invocation.

### First-call route and source coverage

The new branch **did fire live** on q001/repetition one: DDG challenge → Bing success, with no Marginalia invocation or fabricated skip record. It returned ten Bing results in **2,145 ms**, including **1,510 ms pacing** and 635 ms excluding pacing. Bing's provider span was 240 ms. The historical first-window q001 took 6,327 ms with a Marginalia failure; that time-separated comparison is descriptive, not an isolated live code-effect estimate.

Positive-source counts were **20 Marginalia / ten Bing**, split 6/4, 7/3 and 7/3 by repetition. q001's later repetitions returned to Marginalia; the promotion did not persist. Compared with the two preceding all-positive-Marginalia q001 windows, the first-call source preference is visibly different. No query-level relevance equivalence is asserted. The new path avoided the pending Marginalia call rather than proving what that uncalled upstream request would have returned or how long it would have waited. Marginalia recovery after Bing empty/error/filtered outcomes is established by deterministic tests; those outcomes did not occur in this live invocation.

The maximum now occurred at q002/repetition one: **4,836 ms**, including 3,018 ms pacing and 1,818 ms excluding pacing. That leaves only **164 ms** below the strict threshold and retains the normal Marginalia-empty → Bing chain after historical DDG backoff. The targeted first-call fix does not guarantee later sequential fallback tails. These 30 observations are kept separate from the preceding 90, with no blended success rate or sustained-SLO claim. Upstream timing/cache state still vary, and a broader time-separated observation is needed to assess durability of the improvement.

## Verification

**1,318 tests passed, three skipped** across 140 passed/two skipped files. Coverage: 83.97% statements, 78.39% branches, 84.46% functions, 85.50% lines. All 18 new route regressions passed. Build, source/test type checks, lint, formatting, **20 qualification tests**, doctor/recovery/MCP smoke and package verification passed. An initial sandboxed full run could not create temporary SQLite hard links/junctions (`EPERM`); the complete suite passed with the required filesystem permissions, without changing those tests or product recovery behavior.

Independent Python checks recomputed each overall/query/repetition/provider count, strict threshold and percentile, all slow observations and provenance hashes; separately frozen source/build/corpus identities remained unchanged after the live run. Existing historical raw receipts are untouched. No new dependencies, paid API/model usage, production database writes, deployment or hosted account changes were made. Branch CI is tracked separately from the local/live evidence.
