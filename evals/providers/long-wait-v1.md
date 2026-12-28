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
