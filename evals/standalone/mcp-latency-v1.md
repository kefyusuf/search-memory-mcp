# Actual MCP-client latency with DeepSeek — issue #282

## Conclusion

The installed **Claude Code 2.1.358** application completed four real `web_search` calls against the actual local stdio MCP server, using **DeepSeek Flash** for its model. Two calls returned three results each; two returned application-level tool errors. No call was both resultful and under five seconds. This verifies actual tool invocation/response interoperability, **not** acceptable provider availability or latency. A successful CLI exit is not a successful search-service qualification.

The [machine-readable receipt](mcp-latency-v1.json) separates client, model access, MCP timings, provider HTTP usage, cost estimates and the earlier blocked attempt. The provider-only [ten-query snapshot](../providers/empty-reuse-v1.md) is a different workload/window and is not directly comparable as a paired client overhead experiment.

## Method and isolation

- Executed product/observer commit: `0ac1363ec41ca26bcc53a781c5ee6fe6bde04a03`; Node 24.22.0 / Windows x64.
- Actual installed application, strict supplied MCP configuration, only `server_status` and `web_search` allowed, built-in file/shell/web tools disabled. Separate disposable workspace/database, existing qualified local model cache, remote model downloads disabled, cross-lingual processing and reranker disabled. The normal handlers, real local embeddings/cache and real free providers are used; no fixture results replace them.
- Configured provider order `duckduckgo,marginalia,bing`; four sequential searches, public panel queries q002/q009 only, maximum 24 actual HTTP requests and 45-second local request deadline. No benchmark pacing inside these real tool calls. No other project tests were running concurrently; the workstation is not a dedicated benchmark host.
- Claude subscription access was initially blocked before launch by automatic permission review. The user then selected an existing paid DeepSeek API. Only child-process environment/temporary loopback forwarding was changed; no global client/account/billing settings or production data were changed. DeepSeek's [official Claude Code integration](https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/) supports this client/model separation.
- A transparent observer times client request to server response with a monotonic clock. It exports only allowlisted counts/timings/cache/provider metadata. Private CLI/model streams, queries, result text/URLs, credentials and personal paths remain outside versioned evidence. Source/build/panel hashes and qualification-harness identities are recorded.

## Actual measured calls

UTC **2026-12-27 14:30:34.560–14:33:07.145**. MCP protocol `2025-11-25`. Initialization RPC **6 ms**, tools/list **1,326 ms**, read-only status **6 ms**. Initialization RPC is not a cold process/model-startup measurement.

| Sequence | Public query / requested phase                         | MCP tool duration ms | Observed result                        |
| -------- | ------------------------------------------------------ | -------------------- | -------------------------------------- |
| 1        | q002, no date bound / first use                        | **27,562**           | Tool error: no usable provider results |
| 2        | q002, from_date 2020-01-01 / different cache namespace | **25,940**           | Tool error: no usable provider results |
| 3        | Same dated q002 / intended repeat                      | **13,541**           | Three results, **cache miss**          |
| 4        | q009, no date bound / distinct query                   | **15,015**           | Three results, **cache miss**          |

The exact query/phase inputs were checked against the versioned public panel without exporting query text. All searches used fallback, JSON, three results, no deep fetch or expansion. The intended cache phases are not relabeled as hits: the earlier errors produced nothing to cache. No negative-cache hit was observed either.

The successful q002 call spent **2,516 ms** on Marginalia error, then **10,966 ms** on Bing success; q009 spent **2,510 ms** on Marginalia error and **12,395 ms** on Bing success. DDG was in health backoff on both. Wire-tool durations also include ordinary local processing; these provider components demonstrate that the later latency is not simply model-generation time or artificial benchmark pacing. The earlier error tool responses have no structured attempt array; sanitized private-result categorization confirms provider unavailability/Marginalia budget errors without publishing raw diagnostics.

Four calls used **10/24 HTTP requests**, three network failures, zero budget rejections, peak provider concurrency one. Normal EOF/shutdown completed; no task-owned observer/server processes remained. There was no timeout, extra client retry or second application run to obtain a favorable outcome.

## Separate model/client time and bounded cost

The outer runner measured **152,583 ms** including process startup/shutdown, model/API waits and all MCP work. The CLI reported **148,134 ms** for its session and **55,871 ms** of API round-trip time over six turns. API round-trip time includes network/provider queueing and is **not isolated model inference time**. These spans are not claimed to be additive exclusive phases.

Six DeepSeek Messages requests succeeded. A qualification-only local gateway enforced an **eight-request maximum**, **128 KiB request limit**, **32-message limit**, **4,096 output tokens**, non-thinking text-only mode, no server-side web tools, and a **USD 0.35 total pre-dispatch reservation cap**. Three offline gate tests passed. It forwarded only to the fixed HTTPS DeepSeek endpoint and did not persist request/response content or API keys.

Using the [official peak cache-miss input/output rates](https://api-docs.deepseek.com/quick_start/pricing/), the conservative pre-dispatch reservation totaled **USD 0.0842166**. Reported token usage, conservatively pricing cached input as cache misses, gives **USD 0.0109269** as a peak-rate usage ceiling. The CLI independently reported **USD 0.06509**, using its own custom-model accounting. These are distinct estimates; **none is a verified invoice**. No paid search-provider API, model switch or hosted account setting was used to evade the cap. The [compatibility documentation](https://api-docs.deepseek.com/guides/anthropic_api/) distinguishes thinking-mode token behavior; the gateway explicitly disabled thinking for the bounded call.

## Cursor CLI discovery-only evidence

Installed Cursor CLI **2026.09.10-fd3934a** also connected through its native `mcp` commands with no hosted model call or provider HTTP request. Enable validation and list-tools each initialized a server. The observed initialization RPCs were **884 / 970 ms**, tools/list RPCs **1,044 / 5 ms**. The list-tools CLI process took **6,349 ms** including its own startup/shutdown. This is real native discovery evidence only: **Cursor web_search latency remains unmeasured**. It is not substituted for the completed DeepSeek-backed Claude Code tool-call measurements.

## Next concern

Conditional empty-result reuse is tested, but neither live window supplied a reusable Marginalia empty. The main observed production-path concern is now **provider availability and uncached fallback tails**, including Bing's roughly 11–12-second successful calls and the initial multi-provider failures. Further work should measure those paths and evaluate end-to-end deadlines with explicit result-coverage tradeoffs. Tightening a timeout or excluding failed calls alone would not demonstrate a better service.
