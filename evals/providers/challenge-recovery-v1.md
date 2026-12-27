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
