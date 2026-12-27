# Actual MCP client follow-up — issue #286

One installed **Claude Code 2.1.358 + DeepSeek Flash** invocation completed four real searches with three results each: **2,217 / 260 / 87 / 1,779 ms**, all below five seconds. [Redacted receipt](mcp-latency-v3.json). Executed commit `7b985eed51caa98bc6686b569019a4f010a86f9d`, UTC **2026-12-27 18:18:59.380–18:19:14.001**, Windows x64, Node 24.22.0. This is actual native-client/local-server evidence, not Claude-subscription or Cursor inference evidence.

| Call | Fixed public input         | RPC ms | Outcome                                            |
| ---- | -------------------------- | -----: | -------------------------------------------------- |
| 1    | q002, no date bound        |  2,217 | Semantic miss, Marginalia live empty, Bing success |
| 2    | q002, from_date 2020-01-01 |    260 | Semantic miss, exact-empty reuse, Bing success     |
| 3    | Identical dated q002       |     87 | Semantic hit, no provider HTTP                     |
| 4    | q009, no date bound        |  1,779 | Semantic miss, Marginalia success                  |

All calls requested fallback, JSON, three results, no deep/expansion. The unchanged fixed public sequence used an isolated workspace/database and existing local models, remote downloads disabled. No artificial benchmark pacing was inserted. Seven provider HTTP requests, zero network failures/rejections, no tool errors; the four-search/24-HTTP allowlist limits were respected. Normal client EOF/server exit and absence of task-owned processes were verified. Raw model streams, private paths, queries, results and credentials remain uncommitted; numeric provider phases and source/build hashes are retained.

Initialization took 763 ms, tools/list 2 ms and status 5 ms. CLI session duration was 10,772 ms, API round trips 6,281 ms and outer launch/shutdown wall time 14,619 ms. These different, potentially overlapping spans are not additive; API time is not isolated inference time.

The qualification-only fixed-endpoint gateway retained its eight-request, text-only/non-thinking, 128 KiB input, 32-message, 4,096-output-token and **USD 0.35 conservative pre-dispatch reservation** limits. Six successful model requests reserved **USD 0.0876792**; pricing all reported input usage including cache reads at the peak miss rate gives a conservative usage ceiling of **USD 0.0121026**. CLI cost accounting is retained separately. None is a verified invoice. See [official pricing](https://api-docs.deepseek.com/quick_start/pricing/) and [Claude Code compatibility](https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/). No paid search API, hosted account/billing change, production database write or deployment was used.

The [wide panel](../providers/cooldown-release-v1.md) also met the threshold in this one window. Its new cooldown paths did not fire; upstream conditions and existing cache reuse prevent full causal attribution or a sustained-SLO claim. Prior [v1 failures](mcp-latency-v1.md) and [v2 successes](mcp-latency-v2.md) remain intact. Only one model-backed client invocation was executed.
