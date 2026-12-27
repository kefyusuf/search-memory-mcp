# Actual MCP-client phase observation — issue #284

## Scope and conclusion

One installed **Claude Code 2.1.358** invocation backed by the user's existing **DeepSeek Flash** API completed four real searches, all resultful and below five seconds: **3,485 / 726 / 105 / 2,501 ms**. Each returned three results. This small current window is better than the retained [v1 observation](mcp-latency-v1.md), where only two of four searches were resultful and none was below five seconds; changed upstream conditions and cache availability prevent assigning that entire difference to code.

[Complete redacted receipt](mcp-latency-v2.json). Executed commit `06fb529723e623e2caddc0cc40fbbef5094917c8`; UTC **2026-12-27 17:17:43.119–17:18:02.491**, Windows x64 / Node 24.22.0. The actual local server, native providers and qualified local model cache were used; remote model downloads, cross-lingual processing and reranker were disabled. No fixture results replaced model/provider output. This is neither Claude-subscription nor Cursor inference evidence.

## Inputs, RPC timing and cache boundaries

The same public q002/q009 sequence, strict MCP configuration and allowlisted status/search tools were retained. All searches used fallback, JSON, three results, no deep/expansion. The qualification server admitted only the fixed two public queries, at most four sequential searches and 24 provider HTTP requests. No artificial benchmark pacing was inserted into these application calls.

| Call | Public input / requested phase                   | Actual MCP duration ms | Actual result and cache state                                            |
| ---- | ------------------------------------------------ | ---------------------- | ------------------------------------------------------------------------ |
| 1    | q002, no date bound / first use                  | **3,485**              | Three results, semantic miss; Marginalia live empty followed by Bing     |
| 2    | q002, from_date 2020-01-01 / different namespace | **726**                | Three results, semantic miss; Marginalia negative hit, Bing live success |
| 3    | Identical dated q002 / repeat                    | **105**                | Three results, semantic hit, zero provider HTTP                          |
| 4    | q009, no date bound / distinct query             | **2,501**              | Three results, semantic miss; Marginalia live success                    |

On call one DDG challenged after 896 ms, Marginalia returned empty after 1,774 ms (including the requested one-second server wait), and Bing returned results after 294 ms. On call two the local empty reuse dispatched no Marginalia HTTP and Bing succeeded after 303 ms. Call four used Marginalia after 1,817 ms, including another server-requested wait, and did not invoke Bing. Local embedding/ranking/response processing is included in RPC durations, so provider spans do not exhaust total tool time.

Provider DNS prevalidation was **16 ms** on the first Bing call and **10 ms** on the second; connection/headers were **143 / 109 ms**, body **42 / 141 ms**, parsing **92 / 43 ms**. These reproduce the cheap path, not the old uninstrumented 11–12-second Bing wait. The [wider provider report](../providers/uncached-fallback-v1.md) retains three multi-second fallback misses and its unmet p95 objective; this four-call success does not generalize to a service SLA.

Phase observers are explicitly scoped and export only allowlisted provider names, statuses, counts and numeric timings. Successful tool metadata includes phases; failed tool responses preserve the existing no-structured-content contract. The qualification harness separately records safe provider observations even when a tool fails. No raw query, result URL/text, DNS address, private model output, key or personal path is committed.

## Separate startup, API and process timings

MCP protocol `2025-11-25`; initialization RPC **1,477 ms**, tools/list **428 ms**, read-only status **5 ms**. The CLI reported **13,534 ms** for its session and **6,486 ms** of API round trips over six turns; the outer process runner measured **19,371 ms** including launch/shutdown. API duration includes network/provider waits and is not isolated inference time. These spans have different boundaries and are not asserted to be exclusive/additive. Existing model files were already present; there is no cold OS/DNS/model-download claim.

All four tool responses completed without error or client retry. Seven provider HTTP requests, no network failures/rejections, peak HTTP concurrency one. One exact empty hit and one semantic hit are visible rather than mislabeled as live provider successes. Normal shutdown/no-task-owned-process verification is recorded separately.

## Bounded model access

The existing qualification-only fixed-endpoint gateway retained its eight-message-request maximum, text-only/non-thinking mode, 128 KiB input limit, 32-message limit, 4,096 output-token limit and **USD 0.35 total conservative reservation cap**. The [official DeepSeek peak cache-miss rates](https://api-docs.deepseek.com/quick_start/pricing/) were rechecked on the measurement date. Six model requests reserved **USD 0.0878577**, below the cap; conservatively pricing reported input usage (including cache reads) at the peak miss rate gives **USD 0.0120654** as a usage ceiling. CLI accounting is retained separately in the JSON. None is a verified invoice.

No paid search API, native server-side web tool, account/billing change, production data write or deployment was used. The model access uses DeepSeek's [official Claude Code/Anthropic compatibility](https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/); the client/model distinction is explicit. Only one model-backed application run was executed; failed historical observations were not replaced.
