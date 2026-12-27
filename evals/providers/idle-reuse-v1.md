# Guarded idle retention across fallback gaps — issue #294

## Problem, scope and hypothesis

Source: the user's request after merging #293. The preceding [three-window new-order sample](source-windows-v1.md) retained a q002/repetition-one miss of 5,774 ms: 3,022 ms measured pacing, 2,018 ms Marginalia clean-empty work and 734 ms Bing work. Bing q001 completed at 20:40:48.211 UTC; Bing q002 started at 20:40:53.251, an idle gap of **5,040 ms**, and recorded a fresh 7-ms socket lookup. This suggests avoidable reconnection as a contributing cost, not a proven complete cause of the exceedance.

Installed Undici 8.14.1 defaults unhinted idle retention to four seconds; the guarded agent now explicitly uses **ten seconds**. [Official Undici Client options](https://github.com/nodejs/undici/blob/main/docs/docs/api/Client.md) describe this default and how server hints override it. The existing hint threshold and maximum remain unchanged, and a shorter server hint or server-side close can still prevent reuse. No connection reuse is guaranteed and the entire historical latency miss is not attributed to this setting.

This change applies to **all shared guarded HTTP clients**, including content retrieval, not just Bing. An unhinted idle socket can remain open six seconds longer, increasing transient idle-resource retention. Existing server-hint maximums and explicit graceful shutdown remain in force; ten seconds is a default, not a new universal maximum or minimum. No new sockets are opened speculatively. The global dispatcher, provider/source preference, query/locale, benchmark pacing, Marginalia's requested wait, active-request/provider deadlines and cache boundaries are unchanged.

Every request still validates its URL and both DNS families before dispatch, including when a warm connection exists. Every new socket still uses guarded lookup, preserving Host/TLS identity and rejecting nonpublic peers. Existing manual redirect/hop checks, body ownership and caller cancellation remain unchanged. No DNS cache or security-check bypass is introduced.

## Deterministic transport evidence

The real-transport regression first failed on the old policy: after a **5,250-ms inter-request idle gap**, both treatment and old-default control opened two connections. With the explicit retention, treatment uses **one connection**, while a control stripping only the new setting still uses **two**. Both return identical consumed `fixture` bodies, four total HTTP requests, and both DNS-family prechecks still run once per request. This establishes reuse behavior, not a particular latency saving against Bing.

The fixture uses a test-only connector to map a public fixture hostname to its owned local HTTP server, with public URL prevalidation mocked. It exercises real Undici HTTP/1.1/TCP pooling; it is not a live Bing/TLS/HTTP2 performance or production socket-security proof. Existing guarded-fetch/lookup tests separately exercise real private-peer denial. Additional tests cover shorter server idle hints, public-to-private prevalidation on a warm pool, origin isolation, caller cancellation and prompt explicit idle shutdown. No production guard is weakened to reach the fixture.

## Prespecified live validation

Freeze implementation and complete local checks and main-merge workflows, then run **one** unchanged ten-query/three-repeat `wider-repeat-v1.jsonl` default fallback panel: concurrency one, 1,500-ms actual-provider-invocation pacing, shared health/cache state, **100 actual HTTP maximum**, no paid API/model calls and no favorable reruns. Do not run local tests/builds during the panel. Retain every adverse/empty/skip/cache outcome, source mix and phase, especially q002's first-use Marginalia/Bing spans and the elapsed gap since the previous Bing call.

The primary denominator remains resultful completion **strictly below 5,000 ms including pacing**; exactly 5,000 fails. A missing socket-lookup phase on a sequential fixed-host call is consistent with reuse, not a direct exported connection-ID trace. Report what occurs without declaring an unobserved path proven. Historical cohorts remain separate, and a single time-separated live window cannot establish sustained SLO, equivalent result relevance or full causal latency attribution. Any failure remains published rather than triggering a favorable-outcome rerun.
