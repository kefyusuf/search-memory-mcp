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

Implementation/protocol frozen before execution at `c7553cf093f1ec4b6cf4a35668bfebd2573ce6bd`; product base #309 merged at `b6e961e`. New timeout regressions failed before implementation, then seven focused tests passed. Full suite: **1,385 passed, three skipped**; qualification: **22 passed**. Build, source/test typechecks, lint, formatting and whitespace checks passed. Initial sandbox run failed unrelated link/process tests; normal local permission rerun passed. No dependency/configuration change was made for the installed Biome schema-version informational message.

The one live panel ran **2026-12-28T13:11:42.627Z–13:13:20.753Z**: **30/30 resultful and strictly below five seconds**, p50 **3,349 ms**, p95 **4,677 ms**, maximum **4,870 ms**. First repetitions **10/10**, later **20/20** below the threshold. q002 durations **3,565 / 3,664 / 3,380 ms**, all resultful. Longest q010 repetition three has only **130 ms** remaining margin; q009 repetition three was **4,677 ms**.

Sources: **27 Bing / three Marginalia**. DDG: one challenge, 29 backoff records. Marginalia: 24 deferred, three successful, two clean-empty records; no provider error/backoff, resumed continuation or cached-empty record. Bing: 27 successful invocations, **zero retry starts**. There were **56/100 admitted transport attempts**, no transport failures or budget/concurrency rejections, peak concurrency one and zero paid calls. Admission counters include the prevalidation stage and are not packet-level HTTP dispatch evidence.

**No live timeout exposure was observed.** Maximum DDG/Marginalia URL prevalidation was **827 ms**. The DDG challenge completed in 387 ms and q002's first Marginalia invocation deferred after 321 ms with 20-ms validation. Thus this panel does not demonstrate causal benefit from the new timer; the bounded failure/late-DNS behavior is established by deterministic fixtures. DDG HTTP/header/challenge latency, Marginalia waits and Bing transport tails can still exceed the combined five-second objective. q010's late Marginalia invocation took 1,379 ms despite a sub-second precheck.

Historical #308 windows remain separate: **26/30**, **26/30**, **30/30** resultful below five seconds (pooled **82/90**, not combined with this panel). Historical source counts **82 Bing / seven Marginalia / one none** are descriptive only; no relevance or independent source-equivalence claim is made.

All **419 source/build/script/dependency/corpus identities** remained unchanged across the live run. The Python reduction retains all current/historical run and attempt records; the independent Node verifier checks every reduction and SHA-256 identity, with a strict 5,000-ms boundary fixture. Raw `initial-validation-v1-live.json`, derived summary and provenance are retained. No favorable replacement or extra live requests were made. PR CI status is tracked in the PR rather than inferred from local results.

[agent] Follow-up recommendation: observe naturally occurring timer exposure at separate times before expanding this policy; prioritize the remaining DDG transport tail and Marginalia initial request cost with explicit availability/source tradeoffs. Broader reliability remains open in #246.
