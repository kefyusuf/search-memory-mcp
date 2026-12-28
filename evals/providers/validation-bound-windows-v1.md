# Time-separated prevalidation-bound observations — issue #312

[user] After merging #311, measure when its one-second DDG/Marginalia prevalidation bound expires, selected source outcomes and resultful fallback consistency below five seconds.

## Prespecified protocol

[agent] Exactly three fresh-process windows starting at least 300 seconds apart: unchanged `wider-repeat-v1.jsonl`, ten queries (five English/five Turkish), three repetitions, default DDG/Marginalia/Bing fallback, concurrency one, 1,500-ms pacing per logical provider start, at most 100 free admitted transport attempts per window / 300 total. Admissions include prevalidation and are not packet-level HTTP dispatch proof. No paid calls, selected queries, forced timeout/retry exposure or favorable replacement. Retain failed/empty/slow outcomes. This is a task-specific protocol, not a permanent release gate.

Preserve #311's policy, prevalidation/total/HTTP budgets, upstream waits, health/cooldowns, cache rules, pacing and address/redirect/security checks. Add only the privacy-safe `validationTimeouts` counter at actual precheck timer expiry. Bind its request scope; late DNS, caller cancellation, slow successful HTTP and generic provider errors cannot invent an expiry. Counter starts survive opaque benchmark network errors. Export only a nonnegative safe integer through timing snapshots, the MCP output schema and the client timing allowlist; no URL/query/header/cookie value is added.

Commit instrumentation/protocol/analysis before live execution, complete local build/tests/fixtures, then freeze source/build/script/dependency/corpus identities. Do not overlap windows or manually launched tests/builds. Provider health, query-cache and prevalidation reuse reset per process, shared within each window. OS/network/upstream state is uncontrolled. q002 follows q001 and is not an isolated cold-network test.

Primary success: resultCount > 0 and durationMs **strictly below 5,000 ms including pacing**; exactly 5,000 fails, fast empty fails. Nearest-rank percentiles include all runs. Retain each 30-run window and pooled 90-run cohort, first/later groups, query/repetition/locale/source outcomes, every q002 path and adverse run, provider statuses/cache/backoff/deferred/resumed/retry/phase counts, network budgets and source result-item counts.

For each nonzero `validationTimeouts` invocation, report window/query/repetition, provider start/finish interval, finish UTC as **counter observation time** (not exact timer expiry/initial DNS start), phase timings, provider outcome, later selected source/result count/duration and strict success. Zero live exposure stays zero and cannot justify more queries. Rounded timings alone never establish timeout exposure. For this frozen instrumented implementation, an absent optional counter in a timing snapshot means zero recorded expiry; missing historical instrumentation remains **unavailable**, not zero exposure. A missing phase duration is not zero. Overlapping DNS/URL/HTTP phases are not additive.

Source effects are descriptive selected-source outcomes and downstream recovery after a timed-out invocation; no claim about an unexecuted source's availability/relevance or global causal gain. Keep #310's 30/30 post-bound panel and #308's three pre-bound windows (26/30, 26/30, 30/30) as separate denominators, without retroactively diagnosing timeout from their timing. One-workstation same-day clustered windows do not establish independent-trial confidence, cross-day/region or sustained SLO. Native MCP client/model inference latency is not qualified by this provider-only executor.

## Observations

Pending the three prespecified windows. No product-policy change is included.
