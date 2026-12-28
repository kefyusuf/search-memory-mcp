# Repeated Bing retry exposure and fallback outcomes — issue #308

[user] Goal: after merging #307, measure naturally occurring clean-empty retry exposure/recovery and resultful completion below five seconds at different times. Implementation is frozen at merge `a623d7c`.

## Prespecified protocol

[agent] This issue's measurement proposal is **three fresh-process windows starting at least 300 seconds apart**, using unchanged `wider-repeat-v1.jsonl` (ten queries, five English/five Turkish), three repetitions each, configured DDG/Marginalia/Bing fallback, concurrency one and 1,500-ms pacing per logical provider start. Maximum 100 actual free provider transport attempts per window, 300 total, including retry/redirect/continuation hops. No paid API/model, forced empty/query selection, favorable rerun or policy/deadline/wait/cooldown/pacing change. Keep failed windows without favorable replacement. This protocol is not a permanent release gate.

Commit protocol/analysis before live execution and freeze source/build/dependency/corpus identity. Finish local checks and main-merge workflows first; do not overlap windows or manually launched builds/tests. Provider health, query cache and prevalidation state reset per process and remain shared within each window; OS/network/upstream conditions are uncontrolled. q002 follows q001 and is not an isolated cold-network request.

Primary success is resultful completion **strictly below 5,000 ms including pacing**; exactly 5,000 fails. Nearest-rank percentiles include all runs, including fast resultless failures. Retain per-window and pooled 90-run statistics, every query/repetition, first/later groups, all nine q002 paths/headroom, source/health/query-cache/deferred/resumed and transport/phase counts. Preserve earlier #306 post-retry 30/30 and #304 pre-retry adverse 27/30 as separate denominators.

For each retry-bearing Bing invocation, record window/query/repetition, provider interval and UTC **counter observation time** (`finishedAt`), retry starts, admitted transport hops, wait phase, provider outcome/count, selected final source/resultfulness/latency and strict threshold. Separate provider recovery, selected Bing wins and downstream recovery after still-empty/failed retry. Starts can precede budget admission and are not guaranteed successful wire dispatch. An initial clean-empty timestamp, exact second-request dispatch and all skipped-retry reasons are not exported. Zero-counter clean-empty records remain explicit, without inventing a reason for skipping.

Report retry/no-retry run cohorts, successful/empty/error retry outcomes and source/state effects. Missing phase fields are not zero measurements and overlapping/multi-hop phases are not additive. Older pre-retry receipts have no retry feature/counter; unavailable telemetry is not failed exposure. Naturally zero live retry exposure must remain explicit and must never trigger extra or selected queries.

These clustered single-day, single-workstation/network windows do not establish sustained/cross-day/region SLO, independent-trial confidence or relevance equivalence. An observed Bing retry recovery does not prove what an unexecuted Marginalia continuation would have returned, nor global causal availability or saved time. Native paid model/client inference is not newly qualified. Broader reliability remains open in #246.
