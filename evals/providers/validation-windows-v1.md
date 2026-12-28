# Repeated DNS-reuse and fallback observations — issue #302

Source: user request after merging #301 at `7e0d8a1b0b8d23eb4653f4ad8a6189d2b8c9bf53`.

## Prespecified protocol

Three fresh-process windows with starts at least 300 seconds apart, unchanged `wider-repeat-v1.jsonl` ten-query panel (five English/five Turkish), three repetitions each, configured DDG/Marginalia/Bing fallback, concurrency one, 1,500-ms pacing per logical start. Maximum 100 actual free HTTP attempts per window, 300 total; no paid API/model calls. Run only the three planned invocations; no forced exposure, favorable rerun, query selection or policy/timeout/wait/cooldown change. A resultful run must complete **strictly below 5,000 ms including pacing**; exactly 5,000 fails. Percentiles use nearest rank over all runs, including errors/resultless outcomes.

Commit protocol/analysis before execution and freeze source/build/dependency/corpus identity. Finish main-merge workflows and local build/checks before execution; do not overlap windows or manually launched tests/builds. All slow/resultless/error/cache/backoff/deferred/resumed records remain in the denominator. Processes reset provider health/query cache/prevalidation state, but OS/network/upstream state is uncontrolled. q002 follows q001 and is not an isolated cold-network request.

Report per-window and pooled 90-run rates/p50/p95/max; every query/repetition, first versus later repetitions, all nine q002 paths, sources/cache/state, HTTP/error/cooldown and deferred/resumed counts. Preserve #300's single window and #298's three earlier windows as separate cohorts, never combine them with the current denominator.

For every transport-bearing provider invocation record, retain URL-validation, DNS, socket lookup, connection/headers, body, wait and parse phases. A DNS-observed cohort contains a `dns4Ms` or `dns6Ms` field even when rounded to zero; a near-zero/no-DNS cohort has neither DNS field and an observed `urlValidationMs <= 1`; all remaining no-DNS records form an explicit other cohort. Exclude backoff/query-cache records without transport from these phase cohorts. Multi-hop phases are aggregated within invocation records, not individual hop latencies. Missing phase fields are not zero measurements; overlapping DNS/socket/connect timings must not be added together.

Native metadata has **no explicit validation-cache-hit counter**. Near-zero/no-DNS records are compatible with prevalidation reuse, not exact hit counts or causal saved milliseconds. No fresh DNS on a warm already-public socket during the ten-second preflight reuse window is the documented tradeoff; every new connection retains guarded peer validation. This evidence increment changes no product code, security policy, cache TTL, provider preference or acceptance criterion.

Three clustered same-morning windows on one workstation/network cannot establish cross-day/region reliability, independent-trial confidence, sustained SLO, source/relevance equivalence or causal before/after improvement. Keep changed upstream/error/cooldown/source state explicit. Existing deterministic controls demonstrate avoidable DNS work; live observations measure consistency under the recorded conditions.
