# Time-separated Bing reuse and recovery observations — issue #316

[user] After merging #315, measure the 30-second positive-prevalidation horizon and backoff correction at separate times, including result availability and resultful fallback completion below five seconds.

## Prespecified protocol

[agent] Exactly three fresh-process windows starting at least 300 seconds apart. Each uses unchanged `wider-repeat-v1.jsonl`: ten alternating English/Turkish queries, three repetitions, default DDG/Marginalia/Bing fallback, concurrency one, 1,500-ms logical-start pacing and maximum 100 free admitted transport attempts; maximum 300 total. Admissions include prevalidation and are not packet-level wire proof. No paid calls, selected queries, forced cache/recovery/retry exposure, extra provider diagnosis or favorable replacement. Retain all failed/empty/slow/backoff outcomes. This is a task-specific measurement protocol, not a permanent release gate.

Preserve merged #315 routing, cache horizons, non-sliding timestamps, deadlines, cooldowns, health thresholds, upstream waits, pacing, retries and URL/socket/address policy. Add only three exact scoped nonnegative safe-integer counters: `validationReuseHits`, `extendedValidationReuseHits` (actual reuse age >=10 and <30 seconds), and `recoveryTripsAvoided` (a successful closed-circuit completion with a five-attempt success rate <=40%, the former trip condition). Half-open recovery and late success during an existing open cooldown do not increment the latter. Record health observations in the same invocation timing scope. Snapshot, SDK output-schema and client RPC privacy allowlists must agree; no raw URL/query/address/header/cookie value is added.

Commit instrumentation/protocol/analysis and complete local build/tests/fixtures before traffic. Freeze source/build/script/dependency/corpus identities. Do not overlap windows or manually launched builds/tests. Provider health, prevalidation and query-cache state reset per process, shared within each window; OS/network/upstream state is uncontrolled. q002 follows q001 rather than representing an isolated cold-network request.

Primary success: resultCount > 0 and durationMs **strictly below 5,000 ms including pacing**. Exactly 5,000 and fast resultless fail. Nearest-rank percentiles include all searches, including fast backoff outcomes. Retain per-window and pooled 90-run metrics, first/later/locale/query/repetition/source outcomes, all q002 paths, adverse searches, phase/provider/cache/deferred/resumed/retry/timeout states and admission/failure/rejection counts. Budget rejections are adverse data, not a reason to replace a window.

For exact extended-reuse/recovery records, retain provider start/finish UTC, query/repetition/window, counts, provider phases/outcome, selected source and final resultfulness/duration. Finish UTC is **counter observation time**, not exact cache-decision or socket dispatch time. Reuse counts include hops/retries and may coexist with DNS within the same invocation; extended hits are a subset of all hits. A hit confirms a reused local precheck, not a successful HTTP response, proven connection reuse or the duration/outcome of an unexecuted DNS lookup. An avoided local trip condition is not an independent global recovery: adjacent successful completions can both meet the old rule, although the old policy might not have admitted the later request.

Treat absent optional counters as zero only for this frozen instrumented implementation. Earlier #314 post-fix and #312 pre-fix panels have unavailable new counters, not zero exposure, and remain separate denominators. Missing phases are not zero; overlapping DNS/URL/socket/header timings are not additive. Zero natural exposure cannot trigger additional/selected queries. Conditional cohorts and different-time panels are not matched controls; no global causal speedup/availability gain, unexecuted-source/relevance equivalence, independent-trial confidence, cross-day/region or sustained SLO claim. Native MCP/model inference latency is not newly qualified.

## Observations

Pending the three prespecified windows. Product policy is unchanged.
