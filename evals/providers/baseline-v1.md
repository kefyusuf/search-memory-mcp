# Provider baseline v1 — 2026-12-27 local / 2026-12-26 UTC

## Measured snapshot

Exact receipts: [isolated](baseline-v1-isolated.json), [fallback](baseline-v1-fallback.json). Both use [baseline-v1.jsonl](baseline-v1.jsonl), three public English/Turkish queries, two repetitions, provider order DuckDuckGo then Bing, Node 24.22.0, Windows x64. Each run was explicitly capped at sixteen HTTP requests, concurrency one and 1,500 ms between provider invocations. Implementation file SHA-256 values and corpus identity are in each receipt. Routing order is a benchmark input, not a product routing change.

| Observation                                  | Isolated          | Fallback          |
| -------------------------------------------- | ----------------- | ----------------- |
| UTC interval                                 | 22:07:42–22:08:02 | 22:08:03–22:08:23 |
| Logical runs                                 | 12                | 6                 |
| Provider attempts / HTTP requests            | 12 / 12           | 12 / 12           |
| Resultful runs                               | 0 / 12            | 0 / 6             |
| Parsed-empty runs                            | 12                | 6                 |
| Provider-error / backoff attempts            | 0 / 0             | 0 / 0             |
| Recovery after empty / error                 | 0 / 0             | 0 / 0             |
| DuckDuckGo attempt p50 / p95                 | 240 / 835 ms      | 281 / 496 ms      |
| Bing attempt p50 / p95                       | 210 / 417 ms      | 185 / 433 ms      |
| Maximum logical-run latency including pacing | 1,974 ms          | 3,647 ms          |
| Paid API-request cost ceiling                | USD 0             | USD 0             |

No resultful latency sample exists: the machine-readable percentile helper uses zero for an empty sample, which must be interpreted as **not measured**, never a zero-millisecond successful search. No HTTP budget rejection, network failure or concurrency above one occurred. Provider attempt latency excludes intentional benchmark pacing; logical-run latency includes it.

All twelve provider attempts in each final run parsed empty. The clean-completion ratio is therefore 100%, while resultful rate is 0%. Neither is an uptime measure. A clean parsed-empty response may mean valid zero results, unrecognized challenge content or changed markup; this run did not independently distinguish those causes. No result text, raw page, account data, request credentials or local path is in the receipts. No challenge bypass was attempted.

Earlier development observations on the same public corpus saw Bing return results in 3/6 attempts, then 1/6, while DuckDuckGo returned 0/6. Those exploratory runs preceded final latency/receipt metadata changes and are not substituted for the final pair. The variation is a reason to retain the poor final measurements and collect a longer baseline rather than tune routing on this snapshot. Error recovery and cooldown behavior are verified by deterministic fixtures; they did not occur in this live pair and are not claimed as live successes.

Only provider-only isolated/fallback execution was measured. Basic MCP end-to-end requests, deep content fetch, aggregate planning, embedding cost, judged relevance, cold OS/DNS/TLS starts and paid providers remain unmeasured. `first-use` versus `repeat-use` appears on every attempt solely to identify within-process reuse. Six observations per provider are insufficient for a stable tail estimate or a time-window availability estimate. Host/bandwidth/maintenance cost is outside the USD 0 API-request figure.

## Initial indicator and SLO proposals

**Source: agent proposal under #260; not an adopted gate, SLA or product promise.** [Google SRE guidance](https://sre.google/workbook/implementing-slos/) motivates choosing user-facing indicators and iterating objectives against observations rather than equating successful transport with user value.

| Indicator                                                   | Observed baseline            | Initial internal proposal                                      | Interpretation                                                                                                              |
| ----------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Resultful fallback runs / total runs                        | 0/6, 0%                      | At least 90% on this fixed public corpus                       | Remediation target, currently fails; not a relevance score or an uptime estimate                                            |
| Logical-run completion latency, including configured pacing | Maximum 3,647 ms in fallback | p95 at most 5,000 ms for comparable completed fallback runs    | Rounded above this sample's maximum; publish empty/error counts alongside latency, so fast failures cannot imply usefulness |
| Paid request cost per explicit run                          | USD 0; no paid API           | Never exceed the operator-approved conservative request budget | Deterministic preflight/transport bound, not independently verified billing                                                 |

The usefulness proposal is deliberately above the observed failure, not a certification. A repeated fixed-corpus sample across different times and an approved provider-policy review are needed before adopting any target. No unmeasured 99.x% uptime, production quality, general semantic relevance or paid cost/SLA is advertised. Existing hosted HOLD/NO-GO gates remain unchanged.

## What should happen next

Keep production routing unchanged. Investigate parsed-empty responses with privacy-preserving, explicit diagnostics to distinguish provider block/challenge, markup drift and valid zero results; then repeat a bounded fixed-corpus sample. Consider a configured licensed API or an owner-operated SearXNG only after its policy, credentials and any paid cap are approved. Do not infer commercial/automated-use permission from HTTP success. Policy review surfaces and reproduction/cost limits are in [README.md](README.md).
