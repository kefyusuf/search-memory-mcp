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

Record failed or blocked application attempts as well as successful calls. Model quota/auth failures do not establish MCP tool latency. Existing subscription CLI access is used; no paid search-provider API or hosted account/billing change is authorized by this measurement.
