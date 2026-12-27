# Exact empty-result reuse and real-client latency — issue #282

## Change and boundaries

Local Marginalia provider instances remember a **structurally confirmed clean empty response** for **120 seconds**, with at most **128 FIFO entries**. Keys include the exact unnormalized query, market and Accept-Language, stored as a SHA-256 digest. No query text or result body is stored in this cache; this is not a claim of anonymity. Cache hits do not extend expiry. Separate provider instances do not share entries. Shared hosted providers explicitly disable this reuse to avoid cross-tenant query state.

The recognized empty UI was observed in a bounded public-query diagnostic: `main` contains the explicit no-results message and an `h1.sr-only` results heading. Script/style/noscript content is excluded. Unrecognized zero-result HTML is now an error, rather than a candidate for negative reuse. Positive results, transport errors, bot-check pages, cancellation and emptiness introduced by domain/date filtering are not cached.

The executor still checks cancellation and health admission first. A hit is reported as `status: empty, cachedEmpty: true`, without dispatching the provider or recording a provider success/failure. It releases any acquired half-open slot without claiming recovery. Open/busy probes retain their normal backoff behavior. The next configured provider is tried in the existing health-aware order. `clear_cache` targets `cache` and `all` invalidate this local state; generation tracking prevents an earlier in-flight response from repopulating a cleared cache. Target `memory` does not clear it.

This improves repeated identical empty-provider work, not the first search, a different query/locale, or a response after expiry. It can delay discovery of newly indexed results by up to two minutes, and does not grade relevance. Existing semantic search-cache hits already avoid provider calls entirely; the additional benefit applies when that layer misses, for example after a filter namespace changes.

## Prespecified provider measurement

One invocation of the unchanged [wider ten-query panel](wider-repeat-v1.jsonl), three repetitions, default providers `duckduckgo,marginalia,bing`, one shared health tracker/provider set, concurrency one, **1,500 ms pacing per actual provider invocation**, maximum 100 actual HTTP requests. Local negative-cache hits, like local health backoff skips, do not dispatch a provider or incur invocation pacing. Pacing has not been reduced for actual calls; removed work is explicitly identified by `cachedEmpty`. Receipts preserve all run durations, intentional pacing, errors, resultful counts and local-hit records. Provider invocation counts exclude both local backoff and negative-cache rows; the legacy attempt-level summary retains its denominator and adds a separate cached-empty count.

Compare with [the prior 30/30 resultful, 28/30 under-five snapshot](latency-budget-v1.md), but do not assign upstream timing differences wholly to this change. Use the strict threshold `<5,000 ms`; exactly 5,000 fails. Freeze code and finish offline verification before the one live run. Do not rerun merely to obtain a pass.

## Prespecified real-client measurement

Use installed authenticated Claude Code and/or Cursor CLI in separate disposable workspaces/databases, the existing qualified model cache with remote model downloads disabled, and the actual stdio MCP server/handlers/providers. No SDK-only run is labeled real-application evidence. A transparent wire observer records monotonic request/response durations, result counts and allowlisted provider/cache metadata, never prompts, query text, URLs, result text or raw errors. Whole CLI/model wall time and startup/initialize timing are reported separately from `tools/call` latency.

The explicit qualification server limits each application invocation to **four searches**, the two fixed public panel queries **q002 and q009**, the default free providers, sequential calls, no query expansion/deep fetch/domain constraint, and at most **24 actual HTTP requests** in total. `server_status` is read-only. No normal product routing/model output is replaced. An offline SDK scope check verifies refused out-of-panel calls and successful status; that check makes no provider request and is not application latency evidence.

The requested sequence is: status; q002 with no date bound (first use); q002 with `from_date=2020-01-01` (different semantic-cache namespace, possible provider-negative reuse); the identical dated q002 call (possible semantic-cache hit); then q009 with no date bound (distinct query). All searches request fallback, JSON, three results, no deep/expansion. Actual wire metadata, rather than phase labels, determines whether a cache was hit. Calls remain sequential; there is no artificial benchmark pacing inside these real client calls. HTTP/request caps and the workstation scope remain explicit; this is not a load test or general client/model SLA.

Record failed or blocked application attempts as well as successful calls. Model quota/auth failures do not establish MCP tool latency. Model access is selected separately from the MCP client; no paid search-provider API or hosted account/billing change is authorized by this measurement.

## Provider observation

Executed commit `0ac1363ec41ca26bcc53a781c5ee6fe6bde04a03`, UTC **2026-12-27 14:15:31.470–14:17:07.076**. [Complete receipt](empty-reuse-v1-fallback.json), [derived summary](empty-reuse-v1-summary.json), [code/panel/artifact provenance](empty-reuse-v1-provenance.json). All runs and failures are retained; no second panel invocation was used to select a better outcome. Node and independent Python calculations verify every query/repetition/provider group, threshold, duration components and hashes.

| Snapshot                  | Resultful | Resultful and <5 s | Full p50 ms | All-run full p95 ms | Maximum ms | Excluding-pacing p95 ms |
| ------------------------- | --------- | ------------------ | ----------- | ------------------- | ---------- | ----------------------- |
| Previous #280 final panel | 30/30     | 28/30 (93.3%)      | 3,225       | 5,000               | 5,087      | 2,071                   |
| This #282 panel           | **29/30** | **24/30 (80%)**    | **2,329**   | **7,322**           | **9,943**  | **4,297**               |

**This live panel does not demonstrate an improvement.** It produced **zero negative-cache hits**, because Marginalia made five unsuccessful calls before entering its existing health backoff; no clean empty result was available to remember. Four Marginalia durations were near its deadline (2,504 / 2,503 / 2,513 / 2,506 ms); the other was 1,783 ms. The categorical receipt does not recover their precise underlying reasons. A later bounded diagnostic independently observed a wait page returning again after the requested wait, consistent with the adapter's existing bot-check error path; it does not identify the exact earlier error retrospectively. No challenge was cached or bypassed.

| Repetition | Resultful | Resultful and <5 s | Full p95 / maximum ms |
| ---------- | --------- | ------------------ | --------------------- |
| 1          | 10/10     | 5/10               | 9,943                 |
| 2          | 10/10     | 10/10              | 2,940                 |
| 3          | 9/10      | 9/10               | 2,434                 |

The five slow resultful observations were repetition-one q001 **9,943 ms**, q002 **6,873 ms**, q003 **6,584 ms**, q004 **7,322 ms**, q005 **7,061 ms**. Repetition-three q005 returned no results in **2,231 ms** and is not counted as a fast success. The subsequent fast repetitions mostly skipped Marginalia in health backoff; this is not evidence of negative-cache acceleration.

DDG: one challenge, 29 backoff records. Marginalia: five errors, 25 backoff records, zero parsed results/clean empties. Bing: 30 calls, 29 resultful, one explicit empty response. There were **36 actual provider invocations**, **90 executor attempt records**, **39/100 actual HTTP requests**, four network failures, zero budget rejections, peak concurrency one. API-request cost USD 0 for these search providers. Three independent bounded Marginalia diagnostics added five HTTP requests outside the panel; raw HTML and one-time continuation links are not part of published evidence.

Deterministic tests establish exact empty reuse, skipped invocation/pacing, cache clearing, health neutrality and stale-state limits. The conditional performance benefit still needs observation in a live window that actually returns clean Marginalia empties. This snapshot cannot support a consistently sub-five-second claim or attribution of lower medians to the cache.

## Real-client model selection

The initial Claude-subscription invocation was rejected by automatic permission review before launch because potential model spend lacked explicit approval; no model request was made. The user then selected an existing **DeepSeek API** for paid model access. The measured client remains installed **Claude Code 2.1.358**, configured for **DeepSeek Flash** using its [official Anthropic-compatible integration](https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/); this is neither a Claude-model nor a Cursor-model inference measurement.

An isolated loopback qualification gateway forwards only Anthropic Messages requests to the fixed HTTPS DeepSeek endpoint. It never logs prompts, responses or keys. It disables thinking, caps output at 4,096 tokens, rejects non-text modalities/server-side web tools, limits request bodies to 128 KiB and message lists to 32, and admits at most eight model requests. Before dispatch it reserves a conservative input-byte-plus-8,192-framing-token/output-token ceiling using verified **peak cache-miss USD 0.30 / USD 1.20 per million input/output tokens**, with a **total USD 0.35** reservation cap. Reservations are not refunded on failed requests. Three offline budget tests passed. These qualification-only bounds do not modify normal product behavior or account settings. See [official pricing](https://api-docs.deepseek.com/quick_start/pricing/) and [Anthropic compatibility limits](https://api-docs.deepseek.com/guides/anthropic_api/); the resulting estimate is not an invoice.

## Actual application result

The [complete real-client report](../standalone/mcp-latency-v1.md) and [redacted receipt](../standalone/mcp-latency-v1.json) record four actual Claude Code + DeepSeek tool calls: **27,562 / 25,940 / 13,541 / 15,015 ms**, two errors and two three-result responses, no sub-five-second resultful call and no negative/semantic cache hit. Total runner wall time was 152,583 ms; CLI-reported model API round trips totaled 55,871 ms and are separate from the wire-tool timings. Ten provider HTTP requests and six DeepSeek model requests stayed inside their independent caps; the pre-dispatch model cost reservation was USD 0.0842166, below USD 0.35. Cursor was tested for native discovery only, not web-search latency. No additional live panel or client inference run was selected to obtain a positive result.

## Offline verification and artifact boundary

Final local checks passed: build, both type checks, lint/format, **1,273 tests / three skipped**, **19 qualification tests**, MCP/doctor/recovery smoke and package validation. Seventeen empty-cache regressions cover TTL/key/instance isolation, classification, cancellation, capacity, in-flight invalidation, half-open admission, filtering, clearing, skipped invocation/pacing and the serialized output contract; three timing-observer tests cover correlation and redaction. Separate offline qualification checks exercised the real isolated server's request allowlist and the DeepSeek reservation gate.

After the frozen live implementation, the optional `cachedEmpty` boolean was also explicitly advertised in the MCP output schema and tested with the SDK validator, including rejection of an invalid string value. The earlier schema allowed additional fields; this follow-up adds the advertised type without changing provider/cache execution. Live receipts retain the exact measured commit and are not silently relabeled as a new execution. Independent Python checks verified both published receipts, phase inputs, failures, timing, costs, source/build hashes and redaction. No production database writes, production deployment or hosted account/billing change occurred.
