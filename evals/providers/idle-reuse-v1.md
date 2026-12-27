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

## Retained live result: q002 target remains unmet

Executed frozen commit `07c972db382df314f5709eea6caf2e59f55db987`, UTC **2026-12-27 23:39:19.573–23:40:51.042**, Windows x64 / Node 24.22.0. Local verification and all main-merge workflows finished before execution; no local test/build ran during the panel. Exactly one invocation exited zero; there was no favorable rerun. [Raw receipt](idle-reuse-v1.json), [independently checked summary](idle-reuse-v1-summary.json), [Bing phase/gap observations](idle-reuse-v1-transport.json), [provenance](idle-reuse-v1-provenance.json).

| Observation  | Resultful | Resultful strictly below 5 s | Full p50 ms | Full p95 ms | Maximum ms |
| ------------ | --------- | ---------------------------- | ----------: | ----------: | ---------: |
| Repetition 1 | 9/10      | 8/10                         |       3,274 |       5,768 |      5,768 |
| Repetition 2 | 10/10     | 10/10                        |       2,997 |       4,679 |      4,679 |
| Repetition 3 | 10/10     | 10/10                        |       2,771 |       3,327 |      3,327 |
| Overall      | **29/30** | **28/30 (93.3%)**            |   **2,997** |   **4,842** |  **5,768** |

Resultful-only p95 was 4,679 ms; the primary all-run p95 remains 4,842 ms. Excluding-pacing p95 was 2,152 ms and is secondary. Used **57/100 HTTP**, with one network failure, zero budget rejections and peak concurrency one. These results **do not demonstrate improved overall live consistency** over the earlier 89/90 sample or the earlier all-resultful single panel. The failed and slow observations remain in the denominator.

### q002: warm Bing, but waiting still dominates

q002/repetition one returned ten Bing results in **5,768 ms**, comprising **3,005 ms pacing** and **2,763 ms excluding pacing**. Marginalia failed after **2,515 ms**, with `provider-error` categorization, two transport attempts and **2,011 ms requested wait**. The redacted receipt does not retain a more specific exception diagnostic; its timing is consistent with the existing 2,500-ms provider budget. Bing succeeded in **247 ms**: URL validation 5 ms, connection/headers 155 ms, body 38 ms, parsing 48 ms, with **no socket-lookup phase field**.

The preceding Bing provider finished **5,521 ms** before this invocation. The missing lookup is consistent with reuse across the targeted gap, whereas the old adverse q002 observation recorded a lookup and a 734-ms Bing span after a 5,040-ms provider gap. This is not a direct connection-ID/TLS/protocol trace or a controlled latency comparison: DNS/header/body and Marginalia behavior also changed. Controlled TCP tests establish the idle-reuse effect; the live window cannot assign the entire 734→247-ms difference to it.

The q002 end-to-end duration is effectively unchanged versus the old adverse 5,774-ms observation. Marginalia's longer wait/failure consumed the available gain. With a full 2,500-ms Marginalia attempt plus about 3,000 ms unchanged pacing, the chain can already exceed five seconds before Bing completes. **Idle retention alone cannot bound that case.** A separate wait/routing decision with explicit source/coverage/deadline tradeoffs remains necessary; no such policy is silently introduced here.

### q006 and source mix

q006/repetition one returned **zero results** in **4,842 ms**: Marginalia parsed empty in 1,347 ms and Bing parsed empty in 481 ms, with 3,014 ms pacing. Its Bing call followed a **14,120-ms provider gap** and had a socket-lookup phase; the trace is consistent with a fresh connection, not observed warm reuse. No root cause for the upstream/parsed emptiness or causal relation to the retention change is established from this metadata-only receipt. Later q006 repetitions returned results. The event is retained as a resultfulness failure, not hidden because its duration was below five seconds.

DDG had one challenge and 29 backoff records. Marginalia had 24 actual invocations: 20 positive, three live empty and one error; five additional records were exact-empty hits, down from six in earlier successful panels. Bing had ten actual invocations: nine positive and one parsed empty. Winning sources were **20 Marginalia /nine Bing /one resultless**, versus earlier 20/10 all-resultful windows. Routing code and source preference did not change; the observed source-count difference is not a new relevance or quality qualification. No raw result content was collected.

All ten actual Bing calls retain their safe phases and provider-span gaps. Several calls with roughly 4.8–9.7-second gaps lacked a socket-lookup field, while calls after roughly 10.3–14.1-second gaps recorded it. These observations are consistent with bounded reuse but remain numeric proxies rather than exported socket identities. No general latency reduction or sustained SLO is inferred.

## Verification and remaining work

**1,324 tests passed, three skipped**, across 141 passed/two skipped files. Coverage: 83.97% statements, 78.39% branches, 84.46% functions, 85.50% lines. The six new real-transport regressions and the targeted 19 guarded-fetch/lookup tests passed; the paired idle regression failed before the fix. Build, source/test type checks, lint, formatting, **20 qualification tests**, doctor/recovery/MCP smoke and package verification passed. No new dependencies were introduced.

Independent raw metric checks recomputed overall/query/repetition/provider counts, strict success thresholds, nearest-rank percentiles, every adverse observation and source/build/corpus hashes. Dependency identity and the frozen executor remained unchanged; transport observations are derived only from retained allowlisted numeric phases. Artifact hashes are refreshed after formatting. Branch CI is recorded separately.

Agent recommendation: next address the ordinary Marginalia wait-budget critical path while preserving requested upstream waits, caller cancellation, honest attempt reporting and explicit coverage/source tradeoffs. The original q002 total-latency objective remains open. This transport increment establishes a useful reuse behavior; it does not claim that the remaining wait-path problem has been solved.
