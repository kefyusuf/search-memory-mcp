# Recovered-provider availability and Bing prevalidation reuse — issue #314

[user] After merging #313, reduce Bing DNS/connection and multi-provider backoff effects while improving resultful fallback consistency below five seconds.

## Implementation and explicit tradeoffs

A successful response while a provider's circuit is closed no longer opens it solely because the last five attempts contain older failures. History remains intact: a subsequent failure meeting the existing threshold still opens the circuit. Existing open challenge/Retry-After cooldowns and half-open single-probe/exponential recovery remain enforced. This changes the previous unconditional rolling-window trip behavior because #312 retained four Bing errors followed by one success that immediately disabled the recovered provider and left 25 searches resultless.

Bing HTML requests opt into a **30-second non-sliding positive prevalidation horizon**, bounded at 30 seconds internally. Other reuse callers retain ten seconds, even on an origin previously used by a longer-horizon caller; ordinary content requests still validate freshly. Only successful DNS prevalidation resets the observation timestamp; hits do not slide it. Failure, cancellation and late DNS completion cannot grant authorization. Every URL/origin/literal check and every new socket's fresh guarded DNS/address checks remain enforced; no socket addresses are cached.

[agent] Thirty seconds is a task-specific freshness/latency choice, not an industry standard. Bing can reuse a positive precheck for 20 seconds longer than before; actual new connections still resolve/check their peers. This can reduce repeat precheck stalls and avoids opening new backoff on observed recovery. It does **not** accelerate first DNS resolution, an actual new-socket lookup/TLS handshake, or remote headers/body. Recovery may admit more requests after success; the existing pacing, cooldowns and explicit benchmark admission cap still apply. Provider deadlines, upstream waits, configured source order and retry limits are unchanged.

## Prespecified live panel

[agent] Commit implementation, tests, this protocol and offline reduction before live execution. Complete local build/tests, then freeze source/build/script/dependency/corpus hashes. Run **exactly one** fresh-process default DDG/Marginalia/Bing fallback panel using unchanged `wider-repeat-v1.jsonl`: ten alternating English/Turkish queries, three repetitions, concurrency one, 1,500-ms logical-start pacing, maximum 100 free admitted transport attempts. No paid calls, forced failure/recovery/retry exposure, selected queries or favorable replacement. Do not overlap manually launched tests/builds with the panel. Keep all adverse and empty outcomes.

Primary success is resultCount > 0 and durationMs strictly below 5,000 including pacing; exactly 5,000 and fast empty fail. Use nearest-rank percentiles over all runs. Retain all query/repetition/source outcomes, first/later and q002 paths, provider health/cache/deferred/resumed/retry/validation-timeout states, phase observations and network counts. Report Bing phase denominators, including near-zero URL prevalidation without an observed DNS phase, without equating that signature to a proven connection-cache hit. Missing phases are not zero; overlapping DNS/URL/socket/header timings are not additive.

Keep #312's three panels (28/30, 0/30, 26/30 resultful below five seconds) separate; a later panel is not a controlled A/B comparison. Controlled regression/paired-DNS fixtures demonstrate the specific mechanisms; live source/relevance equivalence, unexecuted-provider counterfactuals, global causal improvement, independent-trial confidence and sustained/cross-day SLO remain unqualified. Provider-only measurement does not qualify native MCP/model inference latency.

## Validation and observations

Pending the single prespecified live panel. Broader reliability remains tracked in #246.
