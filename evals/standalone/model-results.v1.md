# Real model and application qualification, 2026-12-26

## Model evidence

[Machine-readable evidence](model-evidence.v1.json) contains fourteen paired online/offline model runs: immutable repository revisions, declared upstream license provenance, actual artifact filenames/sizes/SHA-256, verified ONNX LFS checksums, inference outputs, code hashes and resource measurements. Each offline run used a fresh non-root container, Docker `--network none` and a read-only model cache. All fourteen completed inference with zero loader network attempts; each pair retained identical artifacts. Embedding rankings and summary metrics also matched across the paired Windows/Linux runs.

Twelve models were already in the manifest. Qualification found two existing translation-registry entries, Italian and Dutch, missing from it; they are now pinned and covered by a regression. The intent model's upstream license is Apache-2.0, correcting the former MIT metadata. Marian inference actually loads `encoder_model.onnx` and `decoder_model_merged.onnx`; the manifest now checks these instead of the unused separate decoder file. Existing embedding/model revisions were not changed. The new Italian/Dutch pins cover existing configured languages, not new language support.

The observed Transformers.js 4.3.2 offline pipeline discovery failed with `this.tokenizer is not a function` before the cache-path correction. The fix selects the complete immutable local snapshot and preserves the original model/embedding identity. A separate Windows process and actual Linux network-isolated restarts then passed. Normal project CI retains deterministic no-model tests; full downloads and model qualification remain explicit operations.

## Same-corpus retrieval comparison

Fixture `standalone-v1`, SHA-256 `9c1231e65f882830cd6619c4b5453d5e57e946993d79ddf71cda6fd26032292a`, four documents and sixteen project-authored queries. No query, label, retrieval threshold or ranking algorithm was tuned for this measurement. Each split has six positive and two answerless cases.

| Split    | Mode          | Positive P@1 | Positive R@5 | Positive MRR | Answerless empty results | Source/excerpt errors |
| -------- | ------------- | -----------: | -----------: | -----------: | -----------------------: | --------------------: |
| Tuning   | FTS           |       0.8333 |       0.8333 |       0.8333 |                    1 / 2 |                     0 |
| Tuning   | Actual hybrid |       1.0000 |       1.0000 |       1.0000 |                    0 / 2 |                     0 |
| Held-out | FTS           |       0.5000 |       0.5000 |       0.5000 |                    1 / 2 |                     0 |
| Held-out | Actual hybrid |       0.6667 |       1.0000 |       0.8333 |                    0 / 2 |                     0 |

There are only four documents and a five-result limit, so hybrid recall@5 alone is weak evidence: returning every document trivially includes the relevant one. P@1/MRR expose the meaningful ranking differences. FTS missed both held-out cross-language queries; hybrid ranked the TTL source first for the English query, but ranked the TTL source ahead of the relevant pooling source for the Turkish pooling query. The backend-socket paraphrase also retained an irrelevant WAL source before the relevant pooling source. The negative-query result is a concrete limitation: nearest-neighbor retrieval returns something even for unsupported requests. This run does not establish safe abstention, acceptable production relevance, generated-answer entailment or broad multilingual quality. Source/excerpt checks establish provenance only. The tiny visible held-out set is not an independently sampled benchmark and must not be repurposed for tuning.

## Latency and memory characterization

These are observations on a shared workstation with uncontrolled OS page cache, not SLOs or percentile estimates. A model-load timer begins after imports/metadata lookup; query timers use the direct storage API and exclude MCP transport and assistant latency. Each query has one first search and three warm repeats. The reported warm value below is the median across the eight per-query warm medians in the selected split.

| Measurement                                                 | Windows x64 / Node 24.22.0 | Linux x64 / Node 24.24.0, network none |
| ----------------------------------------------------------- | -------------------------: | -------------------------------------: |
| Populated-cache model load + first inference, fresh process |                    4.119 s |                               39.534 s |
| First hybrid search after ingest/model warm-up              |                  16.923 ms |                               6.989 ms |
| Held-out warm FTS query median                              |                   0.319 ms |                               0.145 ms |
| Held-out warm hybrid query median                           |                   4.298 ms |                               5.114 ms |
| Embedding-run process peak RSS                              |              1,357,600 KiB |                          1,398,784 KiB |
| Embedding artifact cache                                    |          487,352,592 bytes |                      487,352,592 bytes |

An earlier first download plus first embedding took 57.449 s. Earlier isolated cache-only restarts took 1.522 s on Windows and 3.827 s in Linux; the later paired-run values above demonstrate substantial startup variability, especially across a Windows bind mount into Docker. Do not treat the fastest observation as a guaranteed startup budget. No CPU or disk scheduling isolation was applied. The fourteen-model artifact cache totals 5,466,206,670 bytes; default embedding is only its own 487 MB cache. Non-embedding outputs prove load/shape readiness, not classifier or translation accuracy.

## Actual application evidence and remaining blockers

| Application    | Actual version source                                    | Observed result                                                                                              | Unverified / blocked                                                                                                       |
| -------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Claude Code    | CLI 2.1.358; wire client also 2.1.358                    | initialize 2025-11-25, fourteen object-schema tools, stdout RPC, client EOF                                  | model-driven tool call stopped at weekly `429 usage_limit_reached`; in-flight cancellation and server exit not established |
| Cursor CLI     | executable 2026.09.10-fd3934a; generic wire client 1.0.0 | actual status/remember/recall/forget, pending-response SIGINT interruption and fresh-session recovery passed | Windows/Auto/isolated profile only; no JSON-RPC cancellation notification observed; no active-inference preemption claim   |
| Cursor desktop | installed CLI/product 3.36.4                             | inventory only                                                                                               | operator test pending; GUI automation could not initialize                                                                 |
| Claude Desktop | installed product 20.3155.1 / package 20.3155.1.0        | inventory only                                                                                               | actual UI/transport operations unverified                                                                                  |
| Windsurf       | not established                                          | none                                                                                                         | unverified                                                                                                                 |

The observed Claude Code `server/discover` extension probe received method-not-found and correctly proceeded to standard initialize/discovery. Neither application's assistant text is treated as evidence of an RPC that did not occur. Successful raw stdio matrix tests remain a different evidence category. The graphics automation runtime failed before window access (`failed to write kernel assets`, missing path); no user application settings or security controls were changed to work around it.

All tested databases contain only task-owned synthetic data. Account credentials/session logs are not included in the committed evidence. #259 remains open until PR #264 merges; its local qualification evidence is now complete. This does not qualify the other listed desktop applications or approve hosted release gates.

## Actual Cursor workflow completion, 2026-12-27 local time

[Redacted application evidence](client-evidence.v1.json) records the authenticated installed CLI, default Auto backend, client Node 24.5.0, server Node 24.22.0 and actual MCP requests/responses. `server_status`, `remember`, `recall` and `forget` each returned successful RPC and application results. The recalled text matched the synthetic note; a separate read-only SQLite check found zero notes remaining in the test session after deletion.

For cancellation, a test-only transport fixture held the real `server_status` response for 60 seconds after the read-only server handler had completed. The client still had a pending tool call when Ctrl+C was sent 39.826 seconds into that hold. The fixture observed SIGINT, discarded its one held response and exited; no associated observer/server processes remained. The client did not report a completed tool call, and no `notifications/cancelled` frame was observed. A new native CLI session then initialized, discovered tools and completed a fresh status call successfully, with no residual task processes afterward.

This establishes the CLI print-mode process/transport interruption and fresh-session recovery paths. It does not claim server-side cancellation of already-completed work, interruption of an active ONNX kernel, automatic transport resumption, or an interactive application's stop-button behavior. Existing protocol/cancellation unit tests remain the separate evidence for AbortSignal propagation and queued-work cleanup.

Early setup attempts used an invalid disabled-only MCP override, causing the legacy client to ignore the project file; that fixture error was corrected and is regression-tested. Final runs used valid inert command definitions to shadow other configured MCP names, an isolated `CURSOR_CONFIG_DIR`, four explicit MCP permissions, denied file/shell/web permissions, and the CLI's version-specific `mcp_tool_call,get_mcp_tools_tool_call` session selectors. The original global configuration and hosted account/team/billing settings were unchanged. This measured configuration is not blanket certification of every Cursor version or mode.
