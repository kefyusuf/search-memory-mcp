# Independent product roadmap

## Direction and authority

**Source: user, 2026-12-26.** Develop Search Memory MCP as an independent product. [Roadmap #246](https://github.com/kefyusuf/search-memory-mcp/issues/246) supersedes the former maintenance-only decision and the dependency on another document-Q&A project.

The product combines web search, readable/citable sources, persistent memory and a private knowledge index through MCP. The existing local-first distribution and documented hosted direction continue. Customer segment, pricing, hosting budget and launch dates need product evidence and owner decisions.

**Source: project.** The [release-gate matrix](release-gates.md), existing architecture decisions and [model lifecycle](model-lifecycle.md) define the current technical boundaries. G3 invited pilot HOLD, TR-02 HOLD and public L3 NO-GO require their existing evidence and maintainer decision.

## Implementation order

**Source: agent recommendation under the user's product direction.** This is a proposed work ordering; it does not introduce numeric service promises or additional permanent release rules.

| Order | Priority             | Issue                                                            | Outcome                                                                                                                                      |
| ----- | -------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | P0                   | [#257](https://github.com/kefyusuf/search-memory-mcp/issues/257) | Offline installation diagnostics before starting MCP, with actionable Node/SQLite/Chromium checks and private JSON output                    |
| 2     | P0                   | [#258](https://github.com/kefyusuf/search-memory-mcp/issues/258) | User-facing backup/recovery using existing SQLite foundations; preserve notes, knowledge and graph links; reject destructive restore targets |
| 3     | P1                   | [#259](https://github.com/kefyusuf/search-memory-mcp/issues/259) | Real-model bilingual retrieval evidence and versioned client/protocol compatibility, extending the existing qualification plan               |
| 4     | P1                   | [#260](https://github.com/kefyusuf/search-memory-mcp/issues/260) | Measured provider availability/relevance/latency and bounded cost using the current benchmark and tracing                                    |
| 5     | P1 pilot / P2 public | [#261](https://github.com/kefyusuf/search-memory-mcp/issues/261) | Existing hosted operational evidence, bounded invited-user validation, then evidence-driven public expansion                                 |

Larger UI, pricing/billing and public-scale infrastructure follow demonstrated needs and the working agreement. Existing backup, tracing, evaluation and hosted components should be extended before introducing competing implementations. Every implementation issue has scoped acceptance criteria and its own PR; #246 remains the long-lived roadmap.

## Standards and guidance

- **Standard:** [MCP stdio](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio) reserves server stdout for protocol messages. Diagnostic CLI output is a separate explicit mode; no-argument server startup preserves stdio behavior.
- **Guidance:** [MCP security practices](https://modelcontextprotocol.io/specification/latest/basic/security_best_practices) inform the existing authorization, SSRF, untrusted-content and hosted boundaries.
- **Platform API:** [SQLite online backup](https://www.sqlite.org/backup.html) supplies a supported snapshot mechanism; recovery must also validate the resulting database and destination safety.
- **Guidance:** [Google SRE](https://sre.google/workbook/implementing-slos/) bases reliability priorities and SLOs on measured user outcomes; existing synthetic fixtures are not production quality evidence.
- **Guidance:** [OpenTelemetry error recording](https://opentelemetry.io/docs/specs/semconv/general/recording-errors/) informs useful error classification without exposing sensitive exception contents. No telemetry service or automatic egress is selected by this roadmap.
