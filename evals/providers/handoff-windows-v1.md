# Repeated wait-handoff activation and q002 latency — issue #298

## Prespecified protocol

Source: the user's request after merging #297. Run **three fresh-process windows starting at least five minutes apart**, using the unchanged ten-query `wider-repeat-v1.jsonl` panel (five English/five Turkish), three repetitions each, configured DDG/Marginalia/Bing, concurrency one and **1,500 ms pacing per logical provider start**. Health/cache state is shared within each window and reset between processes; OS/network/upstream conditions remain uncontrolled. q002's first use follows q001, so it is not an isolated cold-network request.

Limits: **100 actual HTTP attempts per window, 300 total**, no paid API/model calls and only the three planned invocations. No query, provider order, continuation reserve or outcome-selection changes; do not force activation or rerun for favorable traces. Keep all slow, resultless, failed, empty, cached, backoff, deferred and resumed observations. Freeze implementation/build/dependency/corpus identity before execution, finish main-merge workflows first and avoid manually launched local tests/builds during windows. Actual UTC starts determine spacing.

Primary success is resultful completion **strictly below 5,000 ms including pacing**; exactly 5,000 fails. Report every window and pooled 90-search rates/p50/p95/max, every query/repetition, all nine q002 paths, source/cache state and first versus later repetitions. Keep historical denominators separate. Three clustered same-morning windows on one workstation/network do not establish day/region coverage, independent-trial confidence, sustained SLO or a causal before/after effect.

For every observed `deferred` event retain its UTC observation time, query/repetition/window, initial segment duration, requested wait, subsequent peer outcomes, selected source and resumed records/HTTP phases. Distinguish records, logical invocations, resumed execution segments and HTTP hops. Absence of a resumed record means continuation was not called; an admission-backoff/cache record is not a dispatched continuation. The parser's exact decision timestamp/headroom and wire-level dispatch time are not exported. Do not infer them from segment starts or add overlapping requested wait twice.

The implementation criterion remains unchanged: a validated wait fitting the 2,500-ms owned budget can hand off when it leaves less than 1,000 ms continuation reserve and later configured closed Bing is eligible. Requested upstream waits and original caller deadlines remain authoritative; peer time beyond the requested wait is excluded from that provider-owned budget, not a fresh reset. Source/wall-time tradeoffs remain as documented in [#296 qualification](wait-handoff-v1.md). Zero live activation, if observed, must remain explicit; metadata-only observations do not establish uncalled source/relevance equivalence.

Implementation is frozen at merge commit `c9730b02211d2e6638132fd2e710dca55b5bed9f`. This increment changes evidence/analysis only, not product code or policy. The previous v3 single panel had no live handoffs; previous adverse panels remain untouched.

## Retained observations

All times below are milliseconds, include pacing, and retain resultless runs. Percentiles use nearest rank over all runs.

| Window | UTC start                | Resultful | Resultful <5s |  p50 |   p95 | Maximum | HTTP |
| ------ | ------------------------ | --------: | ------------: | ---: | ----: | ------: | ---: |
| 1      | 2026-12-28T04:49:56.901Z |     27/30 |         13/30 | 6672 | 12779 |   14742 |   38 |
| 2      | 2026-12-28T04:56:19.429Z |     29/30 |         29/30 | 1746 |  4550 |    4967 |   34 |
| 3      | 2026-12-28T05:01:46.604Z |     28/30 |         27/30 | 1872 |  4796 |    5038 |   34 |

Pooled: **84/90 resultful, 69/90 (76.7%) resultful below five seconds**; p50 1904, p95 9754, maximum 14742. Start spacings: [382.528, 327.175] seconds. Network totals: {'requests': 106, 'failures': 4, 'rejected': 0}; zero paid API/model calls.

### Every q002 observation

| Window / repeat | Total | Pacing | Result count | Source | Attempt path (provider:status:duration; cache/resume explicit) |
| --------------- | ----: | -----: | -----------: | ------ | -------------------------------------------------------------- |
| 1 / 1           |  4637 |   3009 |           10 | bing   | duckduckgo:backoff:0 → marginalia:deferred:786 → bing:ok:841   |
| 1 / 2           |  9048 |   1500 |           10 | bing   | duckduckgo:backoff:0 → marginalia:backoff:0 → bing:ok:7548     |
| 1 / 3           |  3725 |   1501 |           10 | bing   | marginalia:backoff:0 → bing:ok:2223                            |
| 2 / 1           |  4550 |   3002 |           10 | bing   | duckduckgo:backoff:0 → marginalia:deferred:1185 → bing:ok:364  |
| 2 / 2           |  1693 |   1506 |           10 | bing   | duckduckgo:backoff:0 → marginalia:backoff:0 → bing:ok:187      |
| 2 / 3           |  1669 |   1503 |           10 | bing   | duckduckgo:backoff:0 → marginalia:backoff:0 → bing:ok:166      |
| 3 / 1           |  4796 |   3025 |           10 | bing   | duckduckgo:backoff:0 → marginalia:deferred:1312 → bing:ok:458  |
| 3 / 2           |  1757 |   1510 |           10 | bing   | duckduckgo:backoff:0 → marginalia:backoff:0 → bing:ok:247      |
| 3 / 3           |  1783 |   1501 |           10 | bing   | duckduckgo:backoff:0 → marginalia:backoff:0 → bing:ok:281      |

q002 overall: 8/9 resultful below five seconds; p95 9048, maximum 9048.

q002 firstUse: 3/3 resultful below five seconds; p95 4796, maximum 4796.

q002 repeats: 5/6 resultful below five seconds; p95 9048, maximum 9048.

q002 withHandoff: 3/3 resultful below five seconds; p95 4796, maximum 4796.

q002 withoutHandoff: 5/6 resultful below five seconds; p95 9048, maximum 9048.

### Every observed wait handoff

| Window / query / repeat | UTC observation          | Initial segment | Requested wait | Subsequent peer(s) | Resumed records | Final source | Total |
| ----------------------- | ------------------------ | --------------: | -------------: | ------------------ | --------------: | ------------ | ----: |
| 1 / q002 / 1            | 2026-12-28T04:50:02.075Z |             786 |           1000 | bing:ok:841        |               0 | bing         |  4637 |
| 1 / q004 / 1            | 2026-12-28T04:50:10.253Z |             844 |           1000 | bing:ok:10882      |               0 | bing         | 14742 |
| 2 / q002 / 1            | 2026-12-28T04:56:26.538Z |            1185 |           1000 | bing:ok:364        |               0 | bing         |  4550 |
| 3 / q002 / 1            | 2026-12-28T05:01:53.207Z |            1312 |           1000 | bing:ok:458        |               0 | bing         |  4796 |

Activation totals: `{"byQuery": {"q002": 3, "q004": 1}, "deferredRecords": 4, "requestedWaitHistogram": {"1000": 4}, "resumedExecutionSegments": 0, "resumedRecords": 0, "runsWithHandoff": 4}`. A zero resumed count means the continuation branch was unobserved live, not that it was exercised successfully. The frozen implementation criteria above explain eligibility; metadata cannot reconstruct the exact decision headroom or prove an uncalled Marginalia source/relevance counterfactual.

### Source, state and adverse outcomes

Winning provider calls and returned item counts: `{"returnedItems": {"bing": 801, "marginalia": 30}, "winningCalls": {"bing": 81, "marginalia": 3, "none": 6}}`. Counts concern providers, not unique URLs, domains or relevance.

firstRepetition: 21/30 resultful below five seconds; p95 12779, maximum 14742.

laterRepetitions: 48/60 resultful below five seconds; p95 7295, maximum 9048.

The [machine-readable summary](handoff-windows-v1-summary.json) retains every window/query/repetition cohort, all 90 paths, provider logical/segment/HTTP/cache/backoff counts and every adverse observation with phase timings. Slow and resultless observations remain in every denominator.

### Separate historical cohorts

| Cohort                            | Resultful <5s |  p95 | Maximum |
| --------------------------------- | ------------: | ---: | ------: |
| #296 prior v3 single window       |         30/30 | 4463 |    4596 |
| #294 pre-handoff transport window |         28/30 | 4842 |    5768 |
| #292 pre-handoff repeated windows |         89/90 | 4474 |    5774 |

Earlier v2 cohorts predate handoff telemetry; their zero deferred count is not a failed exposure. These are unpaired upstream/time/state observations and must not be pooled with the new 90 or used as causal estimates.

## Verification and interpretation

The protocol/analysis/verifier were committed before live window one (`97881334e7e013773aab3bff31f4bf9768879be9`). Main-merge CI, CodeQL and Docker workflows completed successfully before execution (runs 52225179044, 52225179072, 52225179155). Frozen source/build/dependency/corpus hashes were checked after all windows. The independent Node verifier recomputes activation/source/state attribution, strict thresholds, all percentiles and historical cohorts, spacing and SHA-256 provenance; its offline fixtures cover deferred success, resumed success, cached continuation, empty cohorts and the strict 5,000-ms boundary.

Reproduce offline after building the frozen implementation/dependencies: `python -B evals/providers/handoff-windows-v1-analyze.py`, `npx --no-install biome format --write evals/providers/handoff-windows-v1-summary.json`, then `node evals/providers/handoff-windows-v1-verify.mjs`. Formatting restores the committed canonical JSON bytes before hash verification. The provenance includes ignored build artifacts, so hash verification requires that frozen build, not an arbitrary later checkout.

Window one contains 15 Bing segments individually above five seconds. For q002/repeat two, 7,548 ms of Bing work comprises 2,255 ms URL/DNS validation, 2,083 ms connection/headers, 3,155 ms body and 55 ms parse; 1,500 ms pacing makes the total 9,048 ms. The worst handoff, q004/window one, spent 844 ms in Marginalia and 10,882 ms in Bing, totaling 14,742 ms with pacing. DNS, connection and body phases all grew in this window; the metadata does not isolate local contention, network or upstream service as the cause. Windows two and three contain no Bing segment individually above five seconds, but window three still has a 5,038-ms end-to-end exceedance. DDG challenged in every fresh process (three errors, 72 backoff records); Marginalia had six errors and 72 backoff records, and Bing returned six empty results. All 87 Bing logical calls and their empty outcomes remain visible. The 81 Bing / three Marginalia winning calls differ sharply from the earlier 60/30 cohort; errors/cooldown and changed live conditions prevent attributing this shift solely to four handoffs.

The five-second objective remains unproven. Prioritize the retained slow Bing phases and Marginalia error/cooldown-driven source shift before changing the wait threshold. Investigate with bounded metadata controls; preserve pacing, upstream waits, security checks and existing acceptance criteria. No extra live invocations were selected to force activation or improve the score. These clustered same-morning windows do not establish sustained SLO, cross-day/region reliability or a causal speedup.
