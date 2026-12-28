# Time-separated challenge-cooldown headroom and source observations — issue #320

[user] Merge #319 after Docker CI passes, then measure q002 headroom, result-source effects and resultful fallback completion below five seconds at separate times.

## Prespecified protocol

[agent] Exactly three fresh-process windows, starts at least 300 seconds apart, no overlap. Each uses unchanged `wider-repeat-v1.jsonl`, ten alternating English/Turkish queries, three repetitions, default DDG/Marginalia/Bing fallback, concurrency one, 1,500-ms logical-start pacing and at most 100 free admitted transport attempts (300 total). No paid calls, selected queries, forced challenge/recovery/retry, extra provider diagnosis or favorable replacement. Retain every failed, empty, slow, backoff and rejected outcome. Admission counts are not packet-level wire proof. This task-specific protocol is not a permanent gate.

Preserve product policy merged in #319 at `6a4ec003368c3ed118f782077320da467ba10017`: source eligibility, routing, challenge classification, caches, cooldowns, probe admission, deadlines, upstream waits, pacing, retries and URL/socket safety. No instrumentation or product change. Commit protocol/analysis/fixtures before traffic, complete local build/checks, then freeze source/build/script/dependency/corpus identities. No manually launched builds/tests overlap live windows. Local provider/query-cache/health/prevalidation state resets per process and persists within a window; OS/network/upstream/automatic-CI activity is uncontrolled. q002 follows q001 and is not an isolated cold-network request.

Primary success: resultCount > 0 and total duration **strictly below 5,000 ms including pacing**. Exactly 5,000 and fast empty fail. Nearest-rank percentiles include all outcomes. Report per-window and pooled 90-run overall/first/later/query/locale/source cohorts; all nine q002 total durations, signed headroom, pacing, source and provider paths; every adverse search; phase/counter/cache/health/deferred/resumed/retry/timeout states and network budgets. Headroom alone never counts resultlessness as success.

Report observed Bing-before-Marginalia and DDG-backoff paths, source/result-item distribution and actual recovery after Bing empty/error. These signatures show reported execution order, not exact cooldown reason, an unexecuted source's availability/quality or cache-decision/socket timestamps. Existing exact reuse/recovery counters keep their definitions; missing optional counters mean zero only for this frozen implementation. Missing phases are not zero; overlapping DNS/URL/socket/header timings are not additive. Zero natural exposure cannot trigger extra queries.

Keep initial #318 and all three #316 historical panels as separate denominators; do not pool with the new 90. Different-time source and latency associations are not matched causal controls or independent-trial confidence. More foreground Bing can defer an otherwise available Marginalia result. No relevance equivalence, sustained/cross-day/region SLO, native MCP or model-inference latency claim. Verify offline reductions independently in Python and Node, including strict boundary/fast-empty, source/order, spacing/nonoverlap, retained adverse outcomes and all identities/hashes.

## Observations

Pending the three prespecified windows. All outcomes will be retained without replacement.
