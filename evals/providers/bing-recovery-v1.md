# Recovered-provider availability and Bing prevalidation reuse — issue #314

[user] After merging #313, reduce Bing DNS/connection and multi-provider backoff effects while improving resultful fallback consistency below five seconds.

## Implementation and explicit tradeoffs

A successful response while a provider's circuit is closed no longer opens it solely because the last five attempts contain older failures. History remains intact: a subsequent failure meeting the existing threshold still opens the circuit. Existing open challenge/Retry-After cooldowns and half-open single-probe/exponential recovery remain enforced. This changes the previous unconditional rolling-window trip behavior because #312 retained four Bing errors followed by one success that immediately disabled the recovered provider and left 25 searches resultless.

Bing HTML requests opt into a **30-second non-sliding positive prevalidation horizon**, bounded at 30 seconds internally. Other reuse callers retain ten seconds, even on an origin previously used by a longer-horizon caller; ordinary content requests still validate freshly. Only successful DNS prevalidation resets the observation timestamp; hits do not slide it. Failed or cancelled prevalidation and late DNS completion cannot grant authorization. Every URL/origin/literal check and every new socket's fresh guarded DNS/address checks remain enforced; no socket addresses are cached.

[agent] Thirty seconds is a task-specific freshness/latency choice, not an industry standard. Bing can reuse a positive precheck for 20 seconds longer than before; actual new connections still resolve/check their peers. This can reduce repeat precheck stalls and avoids opening new backoff on observed recovery. It does **not** accelerate first DNS resolution, an actual new-socket lookup/TLS handshake, or remote headers/body. Recovery may admit more requests after success; the existing pacing, cooldowns and explicit benchmark admission cap still apply. Provider deadlines, upstream waits, configured source order and retry limits are unchanged.

## Prespecified live panel

[agent] Commit implementation, tests, this protocol and offline reduction before live execution. Complete local build/tests, then freeze source/build/script/dependency/corpus hashes. Run **exactly one** fresh-process default DDG/Marginalia/Bing fallback panel using unchanged `wider-repeat-v1.jsonl`: ten alternating English/Turkish queries, three repetitions, concurrency one, 1,500-ms logical-start pacing, maximum 100 free admitted transport attempts. No paid calls, forced failure/recovery/retry exposure, selected queries or favorable replacement. Do not overlap manually launched tests/builds with the panel. Keep all adverse and empty outcomes.

Primary success is resultCount > 0 and durationMs strictly below 5,000 including pacing; exactly 5,000 and fast empty fail. Use nearest-rank percentiles over all runs. Retain all query/repetition/source outcomes, first/later and q002 paths, provider health/cache/deferred/resumed/retry/validation-timeout states, phase observations and network counts. Report Bing phase denominators, including near-zero URL prevalidation without an observed DNS phase, without equating that signature to a proven connection-cache hit. Missing phases are not zero; overlapping DNS/URL/socket/header timings are not additive.

Keep #312's three panels (28/30, 0/30, 26/30 resultful below five seconds) separate; a later panel is not a controlled A/B comparison. Controlled regression/paired-DNS fixtures demonstrate the specific mechanisms; live source/relevance equivalence, unexecuted-provider counterfactuals, global causal improvement, independent-trial confidence and sustained/cross-day SLO remain unqualified. Provider-only measurement does not qualify native MCP/model inference latency.

## Validation and observations

Implementation/protocol/analysis frozen before execution at `3ef8e49aae27b19d9427ed82e8580f8304a89a0b`; product base #313 merged at `79ce5f8716f93f0e0b00c791a73b198c528b8ca4`. All **420 frozen source/build/script/dependency/corpus identities** remained unchanged.

**The live five-second objective was not met.** The retained single panel ran **2026-12-28T15:27:36.243Z–15:29:13.838Z**: **2/30 resultful, 0/30 resultful strictly below five seconds**, p50 0 ms, p95 **21,549 ms**, maximum **21,555 ms**. First repetitions 2/10 resultful, zero strict; later 0/20 resultful. All 25 later/backoff outcomes had rounded zero duration and no results; the zero median is not healthy latency. The two resultful searches took **17,412 / 19,844 ms**.

Sources: **two Bing / zero Marginalia / 28 none**, 20 Bing result items. Network **15/100 free admitted transport attempts**, 13 failures including ten DDG/Marginalia prevalidation expiries and three Bing failures, zero rejections, peak concurrency one and zero paid calls. No extra live diagnosis or favorable replacement run was made.

### Mechanism evidence and limits

Before the fix, three targeted regressions failed: fresh success opening a closed circuit, the 30-search recovery path, and extended Bing reuse. In the deterministic four-errors-then-success scenario while alternatives remain in cooldown, the retained failing test observed **1/30 resultful**; the fixed test observes **26/30**, while retaining old failure history and honoring challenge/Retry-After cooldowns. A subsequent qualifying failure still trips the circuit; half-open/exponential recovery remains covered.

The paired DNS/HTTP fixture uses identical first-success/repeated two-second DNS and 200-ms HTTP data, with a repeat after 15 seconds. A ten-second control takes **2,200 ms** with **2,000-ms prevalidation**; the 30-second implementation takes **200 ms**, with zero measured prevalidation and no DNS phase on that repeat. This is controlled component evidence, not a global live availability or speedup estimate. Thirty-second exact expiry, no sliding hits, shorter-caller isolation, content freshness, failed/aborted prevalidation and new-socket private/mixed rebinding checks pass.

The live Bing outcome sequence was **success, success, failure, failure, failure**. Opening on the final failure at two successes out of five is still the intended existing threshold. All three providers then emitted backoff for 25 searches. **The fresh-success recovery condition was not naturally exercised in this panel**, so live recovery benefit is not established; these backoff outcomes are retained rather than bypassed to improve the score.

### Every active search and Bing invocation

| Query / repeat | Selected source / count | Total ms | Pacing ms | Bing outcome | Bing ms | URL prevalidation ms | Socket DNS ms | Connect/headers ms |    Body ms |
| -------------- | ----------------------- | -------: | --------: | ------------ | ------: | -------------------: | ------------: | -----------------: | ---------: |
| q001 / 1       | bing / 10               |    17412 |      3026 | ok           |   12371 |                 1287 |          1467 |               8021 |       2928 |
| q002 / 1       | bing / 10               |    19844 |      4533 | ok           |   13288 |                    0 |    unobserved |              12510 |        739 |
| q003 / 1       | none / 0                |    21549 |      4529 | error        |   15005 |                15004 |    unobserved |         unobserved | unobserved |
| q004 / 1       | none / 0                |    21555 |      4538 | error        |   15002 |                 6953 |          1854 |               8049 | unobserved |
| q005 / 1       | none / 0                |    17233 |      4521 | error        |   10696 |                    0 |          2428 |              10695 | unobserved |

q006–q010 repetition one and all 20 later repetitions were resultless all-provider backoff paths. The derived ledger retains all 30 searches and every attempt; no adverse row was excluded. q002 was **1/3 resultful, 0/3 strict**, with durations **19,844 / 0 / 0 ms**; both zero-ms paths were resultless.

Bing q002/q005 had zero-ms URL prevalidation without an observed DNS phase; two of five timed invocations have that signature. Two invocations have observed A/AAAA phases and three have observed socket lookup phases. This does not prove a specific connection-cache hit or establish causality versus an earlier network state. q003 failed after **15,004-ms URL prevalidation**, with no observed header phase. Observed socket lookup maximum was **2,428 ms**, connect/headers maximum **12,510 ms**, body maximum **2,928 ms**. Existing first-validation/socket/remote-response tails remain open; the longer positive reuse horizon does not shorten them. DNS/socket phases overlap their enclosing URL/header phases and must not be summed again.

### Exact validation-bound events

The unchanged DDG/Marginalia one-second bound expired **ten times in five searches**, both providers in each first-five query. Provider finish UTC is counter observation time, not an exported exact expiry timestamp. Two affected searches later selected Bing, zero were resultful below five seconds. Missing DNS durations after aborted prevalidation are unobserved, not zero.

| Query / repeat | Provider   | Invocation start UTC     | Counter observation UTC  | Provider ms | Later source / count | Search ms |
| -------------- | ---------- | ------------------------ | ------------------------ | ----------: | -------------------- | --------: |
| q001 / 1       | duckduckgo | 2026-12-28T15:27:36.244Z | 2026-12-28T15:27:37.250Z |        1006 | bing / 10            |     17412 |
| q001 / 1       | marginalia | 2026-12-28T15:27:38.765Z | 2026-12-28T15:27:39.773Z |        1008 | bing / 10            |     17412 |
| q002 / 1       | duckduckgo | 2026-12-28T15:27:55.163Z | 2026-12-28T15:27:56.179Z |        1016 | bing / 10            |     19844 |
| q002 / 1       | marginalia | 2026-12-28T15:27:57.695Z | 2026-12-28T15:27:58.702Z |        1007 | bing / 10            |     19844 |
| q003 / 1       | duckduckgo | 2026-12-28T15:28:15.002Z | 2026-12-28T15:28:16.014Z |        1012 | none / 0             |     21549 |
| q003 / 1       | marginalia | 2026-12-28T15:28:17.526Z | 2026-12-28T15:28:18.529Z |        1003 | none / 0             |     21549 |
| q004 / 1       | duckduckgo | 2026-12-28T15:28:36.561Z | 2026-12-28T15:28:37.572Z |        1011 | none / 0             |     21555 |
| q004 / 1       | marginalia | 2026-12-28T15:28:39.084Z | 2026-12-28T15:28:40.087Z |        1003 | none / 0             |     21555 |
| q005 / 1       | duckduckgo | 2026-12-28T15:28:58.106Z | 2026-12-28T15:28:59.120Z |        1014 | none / 0             |     17233 |
| q005 / 1       | marginalia | 2026-12-28T15:29:00.632Z | 2026-12-28T15:29:01.634Z |        1002 | none / 0             |     17233 |

### Provider state and descriptive history

| Provider   |  ok | error | backoff | empty | deferred | Cached empty | Resumed |
| ---------- | --: | ----: | ------: | ----: | -------: | -----------: | ------: |
| duckduckgo |   0 |     5 |      25 |     0 |        0 |            0 |       0 |
| marginalia |   0 |     5 |      25 |     0 |        0 |            0 |       0 |
| bing       |   2 |     3 |      25 |     0 |        0 |            0 |       0 |

No clean-empty Bing retry, deferred wait, resumed continuation or cached-empty observation occurred.

| Separate panel | Resultful | Resultful <5s | p95 ms | Maximum ms | Bing DNS-observed / timed invocations | Near-zero precheck without DNS |
| -------------- | --------: | ------------: | -----: | ---------: | ------------------------------------: | -----------------------------: |
| #312 window1   |     30/30 |         28/30 |   5660 |       6665 |                                9 / 27 |                             18 |
| #312 window2   |      1/30 |          0/30 |  20056 |      20657 |                                 4 / 5 |                              1 |
| #312 window3   |     30/30 |         26/30 |   6330 |       6934 |                               10 / 27 |                             17 |
| #314 current   |      2/30 |          0/30 |  21549 |      21555 |                                 2 / 5 |                              2 |

These different times and network/source states are not matched controls; historical denominators are not pooled with the current panel. The controlled recovery/DNS mechanism fixes pass, but live five-second consistency and source/relevance equivalence are not established. The slow-valid DNS freshness tradeoff and cold-transport limitations remain explicit.

### Validation and next work

Full local suite **1,398 passed / three skipped**; qualification **23 passed**. Build, source/test typechecks, lint, formatting and whitespace checks pass. Offline Python/independent Node phase fixtures cover missing versus zero DNS, multi-hop denominators, empty cohorts, strict 5,000-ms boundary and the adverse historical panel. Independent verification checks all current/historical outcomes, source/state/event/phase reductions, **420 frozen SHA-256 identities and ten evidence hashes**. Raw receipt, derived ledger and provenance are retained. PR CI status is tracked in the PR.

[agent] Recommended next work: investigate cold Bing prevalidation and socket/headers/body tails under representative network conditions before expanding cache horizons or reducing deadlines. The current failed panel must not be replaced or presented as recovery success. Keep server cooldowns, pacing and socket safety; broader availability and sustained resultful five-second consistency remain open in #246.
