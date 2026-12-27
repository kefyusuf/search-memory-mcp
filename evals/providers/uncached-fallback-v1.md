# Uncached fallback phases and parallel DNS — issue #284

## Prespecified work and measurements

Issue #284 follows the slow actual-client calls retained in #282. Phase diagnostics identify URL/DNS prevalidation, socket lookup, connection/response headers, body reading, parsing and Marginalia's server wait. Only allowlisted numeric durations/counts are exported. The existing contract that tool errors have no structured content is preserved; explicit qualification sessions separately capture allowlisted provider observations, including failures. Local negative-cache and health skips do not invent transport phases.

DNS family timings are children of URL validation, and socket lookup is contained in connection/headers. **These fields overlap and must not be summed.** Durations aggregate over same-origin HTTP hops. An absent field is unobserved/not completed before cancellation, not a measured zero. Phase snapshots are copied so late asynchronous completion cannot mutate a published attempt. No raw query, destination, DNS address, HTML, credential or model text is added to phase diagnostics.

The scoped optimization starts both A and AAAA prevalidation lookups together instead of awaiting them sequentially. Both answers are still awaited and checked; mixed public/private results and no-address outcomes remain fail-closed, and connection-time address validation remains intact. No DNS-answer caching, family omission, identity rotation, challenge bypass, provider-order change or timeout tightening is introduced. This removes additive DNS waits; it cannot remove upstream response latency or make a single stalled family disappear.

### Declared live scopes

1. **Before optimization:** two fixed public queries from the prior ten-query panel (q002 and q009, unchanged, explicit tr/en labels), three repeats, isolated Bing, concurrency one, 1,500 ms per actual provider invocation, cap **eight HTTP requests**. Instrumentation is present but DNS remains sequential. This is a short request-phase baseline, not a 30-observation SLO panel.
2. **After optimization:** the same isolated two-query/three-repeat/eight-HTTP observation, once. Then one unchanged ten-query/three-repeat default fallback invocation with cap **100 HTTP**, existing pacing and shared health/cache instances. Retain all successes, errors, skips and local hits; no reruns merely for a pass.
3. **Actual application:** one isolated installed Claude Code invocation backed by the user's existing DeepSeek API. The prior four-search q002/q009 sequence, free default providers, max **24 provider HTTP** and max **USD 0.35** conservative model reservations are retained. RPC phases/tool time stay separate from model/API and CLI wall time. This is not Claude-subscription or Cursor inference evidence. No project checks run concurrently with the live intervals.

Exact source/build/panel hashes and measured commits accompany each receipt. Time-varying upstream/DNS conditions prevent attributing the full difference between snapshots to code. The strict objective remains resultful and `<5,000 ms`; failures, empty responses and exact 5,000 ms are not fast successes. No sustained SLO or new release gate is adopted.

## Isolated Bing comparison

The [before receipt](uncached-phase-before-v1.json) measured `e922572b16bf4d82774253cfd6b1b7136a13ec16`, UTC 17:06:49.681–17:06:58.732 on 2026-12-27. The [after receipt](uncached-phase-after-v1.json) measured `06fb529723e623e2caddc0cc40fbbef5094917c8`, UTC 17:15:26.943–17:15:36.079. Both returned **6/6** results, six HTTP requests each, no network failure/rejection. In this two-query fixture, local q001 maps to wider-panel q002 and local q002 to wider-panel q009; labels remain tr/en respectively. [Derived comparison/source identities](uncached-phase-summary-v1.json).

| Bing measurement       | Attempt p50 ms | Attempt p95 / maximum ms | Full-run p95 including pacing ms |
| ---------------------- | -------------- | ------------------------ | -------------------------------- |
| Sequential DNS, before | 200            | 452                      | 1,767                            |
| Parallel DNS, after    | 222            | 397                      | 1,796                            |

These observations do **not** reproduce the previous 11–12-second Bing calls or demonstrate a general median speedup. Before-change DNS validation was 8–29 ms; after-change DNS conditions varied up to 59 ms. A deterministic regression isolates the optimization: 60/80-ms family lookups complete after 80 ms instead of sequentially after 140 ms, while still awaiting and validating both. The live p50/p95 differences also contain cold parsing, connection reuse and upstream variance.

## Wider default fallback observation

One unchanged ten-query/three-repeat invocation at `06fb529`, UTC **17:15:36.650–17:17:16.804**. [Complete receipt](uncached-fallback-v1.json), [derived summary](uncached-fallback-v1-summary.json), [provenance](uncached-fallback-v1-provenance.json). The previous snapshots remain unchanged.

| Snapshot      | Resultful | Resultful and <5 s | Full p50 ms | Full p95 ms | Maximum ms | Excluding-pacing p95 ms |
| ------------- | --------- | ------------------ | ----------- | ----------- | ---------- | ----------------------- |
| Previous #282 | 29/30     | 24/30 (80%)        | 2,329       | 7,322       | 9,943      | 4,297                   |
| Current #284  | **30/30** | **27/30 (90%)**    | **2,763**   | **8,110**   | **8,950**  | **5,086**               |

Resultfulness and the under-five count improved in this sample, but p50/p95 rose. **The wide-panel strict latency objective remains unmet.** Repetition counts under five were 10/10, 8/10 and 9/10; each repetition remained 10/10 resultful. The final two repetition maxima were 8,950 and 7,611 ms, versus 4,541 ms for the first. No run was discarded or repeated merely to obtain a pass.

Three misses are fully retained:

| Query / repetition | Full ms | Pacing ms | Marginalia error ms | Bing success ms | Bing URL/DNS ms | Bing connection/headers ms | Bing body ms | Bing parse ms |
| ------------------ | ------- | --------- | ------------------- | --------------- | --------------- | -------------------------- | ------------ | ------------- |
| q009 / 2           | 8,110   | 3,024     | 2,151               | 2,935           | 527             | 1,777                      | 600          | 30            |
| q010 / 2           | 8,950   | 3,019     | 2,512               | 3,418           | 657             | 2,230                      | 484          | 48            |
| q001 / 3           | 7,611   | 3,019     | 2,336               | 2,257           | 556             | 1,165                      | 506          | 30            |

On these misses, DNS validation, connection/headers, body reading and sequential fallback all contribute; parsing is tens of milliseconds, not the dominant multi-second span. DNS/socket child fields overlap the parent phases. The observations do not isolate DNS server time from local scheduling, nor connection time from upstream response wait. They cannot retrospectively identify the exact cause of older uninstrumented 11–12-second calls.

DDG made one challenge call and 29 local health skips. Marginalia made 18 live invocations: 12 resultful, three live empties and three errors; three additional local negative hits and nine health skips remain explicit. Bing made 18 calls, all resultful, with attempt p50 **378 ms**, p95/maximum **3,418 ms**. There were **37 actual provider invocations**, **78 executor records**, **51/100 HTTP requests**, one network failure, zero rejection and peak HTTP concurrency one. A/AAAA DNS queries are intentionally concurrent; the HTTP budget remains sequential.

## Actual application result

The [real Claude Code + DeepSeek report](../standalone/mcp-latency-v2.md) and [receipt](../standalone/mcp-latency-v2.json) retain four successful searches: **3,485 / 726 / 105 / 2,501 ms**, three results each. One negative-cache hit and one semantic-cache hit were actually observed. The first uncached q002 and the distinct q009 also returned below five seconds in this small window. Seven provider HTTP and six DeepSeek model requests remained inside the declared caps. Model/API and CLI wall times are reported separately; this is not a claim of broad sustained sub-five-second performance or full causal attribution to DNS parallelism.

## Verification and limits

Build, both type checks, lint/format, **1,280 tests / three skipped**, **20 qualification tests**, MCP/doctor/recovery smoke and package verification passed. Regressions exercise parallel dispatch and mixed-address denial, phase attribution across the actual guarded provider path, async scope isolation, copied snapshots, failure recording, redaction and the existing tool-error contract. The isolated scope/model-reservation gates were separately checked offline. No manually launched verification ran concurrently with the live windows; the main merge CI had completed before them. Other workstation activity is not controlled.

All observations and costs are descriptive. No timeout tightening, provider preference change, family-check omission, DNS-answer cache, paid search fallback, production write/deployment or hosted account/billing change was made. The remaining issue is wide-panel tail consistency when providers slow or fail; the four-call real-client success does not close that broader reliability question.
