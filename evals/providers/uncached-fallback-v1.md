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
