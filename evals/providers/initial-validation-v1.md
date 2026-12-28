# Initial provider prevalidation bound — issue #310

[user] Goal: after merging #309, reduce initial DDG/Marginalia waiting and validation cost while improving resultful fallback completion below five seconds.

## Implementation and tradeoff

DDG and Marginalia HTML prevalidation now has a 1,000-ms wait budget per hop. Expiry is an ordinary provider error: no HTTP dispatch and no reusable authorization from late DNS completion. It does not label a timeout as a challenge or as a clean empty result. The original caller signal, total provider budgets, same-origin redirect policy, both-family validation, private-address rejection and socket-time DNS checks remain enforced. The timer ends before HTTP transport; it does not shorten body/headers timeouts. Bing, other providers and ordinary content fetches retain their existing prevalidation behavior.

[agent] The one-second value is a task-specific implementation choice motivated by the retained approximately two-second initial DNS stalls and Marginalia's 2.5-second total budget; it is not an industry standard or permanent SLO. Slow but valid DDG/Marginalia DNS may now lose a source that could have succeeded later, including explicit provider-only calls. This is a fail-closed latency/availability tradeoff, not faster DNS resolution. No upstream wait, cooldown, pacing, request limit or security policy is bypassed.

## Prespecified live check

[agent] Commit implementation and this protocol before execution. Run exactly one fresh-process default DDG/Marginalia/Bing fallback panel using unchanged `wider-repeat-v1.jsonl`: ten queries, three repetitions, concurrency one, 1,500-ms logical-start pacing, maximum 100 free provider transport attempts. No paid API/model calls, selected queries, forced retries or favorable replacement run. Finish local checks first and do not overlap the panel with manually launched builds/tests. Freeze source/build/lockfile/corpus hashes before execution and verify them afterward.

Keep all 30 outcomes, including fast resultless searches, timeouts/challenges, retries, cache/backoff/deferred/resumed states and source choices. Primary success is resultCount > 0 and durationMs strictly below 5,000 including pacing; exactly 5,000 fails. Use nearest-rank percentiles over all searches. Report q002 first/later outcomes, first versus later repetitions, sources, provider status/phase counts and any prevalidation-bound evidence without inferring a timeout cause from rounded timings alone.

Compare descriptively with #308's three separate windows (26/30, 26/30, 30/30 resultful below five seconds; pooled 82/90), preserving their denominators. This single nonrandomized same-day observation does not establish causal improvement, source/relevance equivalence, cold OS/network behavior or sustained/cross-day SLO. Provider-only measurement does not qualify real MCP client or paid model latency.

## Validation and observations

Pending local suite completion and the single prespecified live panel. Raw outcome receipt and analysis will be retained alongside this report.
