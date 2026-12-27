# Discarded responses and existing cooldown signals â€” issue #286

## Scoped changes and tradeoffs

The three slow #284 observations combined Marginalia failures, Bing URL/header/body waits and about three seconds of intentional benchmark pacing. This increment fixes concrete response-lifecycle and signal-propagation gaps; it does not assert that these gaps caused every prior miss or guarantee a sub-five-second service.

The guarded provider transport requests cancellation of discarded redirect responses, including missing/invalid/cross-origin targets, terminal hop-limit responses and responses arriving after caller cancellation. It transfers ownership of returned responses to the caller. The shared HTML helper cancels non-OK responses it discards. Successful bodies remain readable by their owner. Cancellation rejection/synchronous failure cannot replace the original HTTP/redirect/cancellation outcome, and an uncooperative cancellation promise is not awaited on the foreground path. Cancellation is requested before fallback; completion of arbitrary underlying cleanup is not guaranteed. This follows [Undici's consume-or-cancel guidance](https://github.com/nodejs/undici#garbage-collection), not a new global connection policy. JSON API callers still own the responses returned to them.

HTTP **429/503 with valid Retry-After** now reach the existing `ProviderRateLimitError` and health cooldown lifecycle, using the existing seconds/date parser and bounds. Missing/invalid headers and other statuses keep their prior ordinary-error behavior. The existing health minimum/maximum bounds still apply. See [RFC 9110 Â§10.2.3](https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3) for header semantics; this increment does not claim support for every status/header use case.

A second valid Marginalia wait page after the requested delay is now the existing typed challenge, while preserving its diagnostic text. The first legitimate wait is still honored; insufficient remaining budget is still an ordinary budget failure, not silently reclassified as a challenge. Confirmed repeated waits use the existing immediate base cooldown, deferred/single half-open probe and recovery lifecycle. No challenge/error is added to exact-empty reuse. The cooldown can temporarily omit independent-index results if the provider recovers early; resultfulness and misses remain in the denominator.

No timeout, provider preference, requested upstream wait, query/locale, DNS policy, cache boundary, identity or paid-search fallback setting is changed.

## Deterministic evidence

Regression tests first failed on missing cancellation, typed Retry-After propagation, terminal redirect ownership and Marginalia challenge admission. Tests cover cancellation rejection/pending promises, successful ownership, cancellation after headers, delta/date/invalid Retry-After, stream-cancellation-before-fallback ordering, challenge skip/recovery, caller cancellation and privacy-preserving benchmark categorization.

An explicit paired control isolates only the typed Retry-After signal. A two-second HTTP 503 provider, one-second healthy provider and unchanged 1,500-ms invocation pacing produce **4,500 / 6,000 / 6,000 ms** when the rate-limit type is deliberately stripped, versus **4,500 / 2,500 / 2,500 ms** when retained. Both return results for all three queries; dispatches to the unavailable provider fall from three to one. This is a controlled fixture, not live speed evidence.

## Prespecified live validation

- One invocation of the unchanged [ten-query panel](wider-repeat-v1.jsonl), three repetitions, one process/shared provider/cache/health state, default `duckduckgo,marginalia,bing`, concurrency one, **1,500 ms per real provider invocation**, cap **100 actual HTTP**. Keep every error, empty, local skip/hit, run duration and phase. Strict success is resultful and `<5,000 ms`, including pacing; exactly 5,000 fails. Do not rerun for a positive outcome.
- One actual installed Claude Code invocation backed by the user-selected existing DeepSeek Flash API, the unchanged four-call public q002/q009 sequence, isolated database/workspace and existing local model cache with remote downloads disabled. At most **24 provider HTTP**, **eight model requests** and **USD 0.35 conservative pre-dispatch model reservations**. API/model/CLI wall time remains separate from MCP tool time; no artificial benchmark pacing is added inside application calls.
- Freeze implementation and complete local checks before live execution; avoid concurrent manually launched verification and wait for the main merge CI to finish. Other workstation activity is uncontrolled. Preserve phase overlap rules, source/build identities and all adverse historical receipts. No sustained SLO or full causal attribution is inferred from these small time-separated windows.

The model budget uses the existing tested qualification-only fixed-endpoint gateway, text-only/non-thinking mode and conservative peak cache-miss rates rechecked in [official DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing/). A reservation or token-based ceiling is not a verified invoice. No production database write/deployment or hosted account/billing change is part of this task.

## Retained live result

Executed frozen commit `7b985eed51caa98bc6686b569019a4f010a86f9d`, UTC **2026-12-27 18:16:56.351–18:18:19.261**, after local verification and main-merge CI. [Raw receipt](cooldown-release-v1.json), [independent summary](cooldown-release-v1-summary.json), [source/build provenance](cooldown-release-v1-provenance.json).

The unchanged panel returned **30/30 results, 30/30 strictly below five seconds**, full p50 **2,806 ms**, p95 **4,444 ms**, maximum **4,503 ms**; excluding measured pacing, p95 was **1,724 ms**. Repetition p95/max were **4,503 / 3,208 / 3,196 ms**, each 10/10 resultful below the threshold. There were **54/100 actual HTTP requests**, zero network failures/rejections and peak concurrency one. DDG challenged once then skipped 29 times; Marginalia had 24 actual invocations (21 positive, three live empty) and six exact-empty hits; Bing's nine invocations all returned results. Actual Marginalia-call p95 was 1,705 ms and maximum 1,724 ms; Bing maximum was 707 ms.

The preceding [#284 panel](uncached-fallback-v1.md) had 27/30 under the threshold, p95 8,110 ms and maximum 8,950 ms. Its three misses combined approximately three seconds of unchanged pacing, Marginalia failures (2,151–2,512 ms) and Bing calls (2,257–3,418 ms), including DNS, headers and body waits. Those adverse receipts remain unchanged.

**Neither the new Retry-After cooldown path nor the new repeated-Marginalia-challenge path fired in this live window.** No live improvement is attributed specifically to discarded-response cleanup. Faster upstream responses and six existing exact-empty hits materially contribute; this time-separated snapshot meets the measurement objective but does not establish a sustained SLO or isolate a causal code effect. The controlled regression fixture establishes the new signal's behavior. Only one panel invocation was executed.

The separate [actual Claude Code + DeepSeek run](../standalone/mcp-latency-v3.md) completed four resultful searches at **2,217 / 260 / 87 / 1,779 ms**, including one negative and one semantic cache hit. These are RPC timings without artificial pacing, not model inference timings.

## Verification

Before freezing implementation: **1,300 tests passed, three skipped**; coverage 83.96% statements, 78.34% branches, 84.43% functions, 85.48% lines. Build, source/test type checks, lint, formatting, 20 qualification tests, MCP/recovery smoke and package verification passed. New lifecycle/admission tests first failed before implementation. Independent receipt checks recompute counts, percentiles and provenance hashes; no new dependencies or product routing/timeouts were introduced.
