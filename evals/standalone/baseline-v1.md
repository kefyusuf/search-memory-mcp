# First standalone diagnostic measurement

Measured locally on 2026-12-26 from the #259 first-increment working tree based on main `c8cda366a6d78c4d3fd26844a14bdc2a2fe85d4b`. This increment changes evaluation tooling/documentation, not retrieval behavior. Node v24.22.0, Windows x64, installed MCP SDK 1.32.3. Fixture SHA-256: `9c1231e65f882830cd6619c4b5453d5e57e946993d79ddf71cda6fd26032292a`.

| FTS-only split | Positive queries | Precision@1 | Recall@5 |    MRR | Answerless empty results | Source/excerpt errors |
| -------------- | ---------------: | ----------: | -------: | -----: | -----------------------: | --------------------: |
| Tuning         |                6 |      0.8333 |   0.8333 | 0.8333 |                    1 / 2 |                     0 |
| Held-out       |                6 |      0.5000 |   0.5000 | 0.5000 |                    1 / 2 |                     0 |

Each split includes two additional answerless queries excluded from positive metrics. These tiny, project-authored diagnostics do not estimate general product quality. The difference between splits and the false positives justify measuring real semantic retrieval; they do not establish that hybrid mode will improve the result. No tuning was performed against these labels.

The real compiled CLI was exercised with these requested protocol versions:

| Requested                         | Negotiated | Tools discovered | EOF exit |
| --------------------------------- | ---------- | ---------------: | -------- |
| 2024-11-05                        | 2024-11-05 |               14 | code 0   |
| 2025-03-26                        | 2025-03-26 |               14 | code 0   |
| 2025-06-18                        | 2025-06-18 |               14 | code 0   |
| 2025-11-25                        | 2025-11-25 |               14 | code 0   |
| unsupported-qualification-version | 2025-11-25 |               14 | code 0   |

All five sessions passed initialize, tool discovery/schema shape, invalid-argument rejection, unknown-request cancellation followed by ping and local status, and JSON-RPC stdout checks. No SIGTERM/SIGKILL escalation was needed. Model loading was intentionally disabled by the qualification preload, and successful real inference is not implied. The tests did not launch any actual desktop application.

Local validation: 1,187 existing tests passed, 3 skipped; four new qualification checks passed; existing coverage floors, format, lint and both type checks passed. Raw JSON contains every query's labels/results and runtime information; reproduce it with the commands in [README.md](README.md). This report records local evidence, not CI status.

Pending under #259: pinned artifact/license/download verification and real Stage 3–4 inference/offline restart; FTS-versus-hybrid ranking and resource comparison; exact application versions and actual in-flight cancellation/reconnect checks. Those remain unverified and #259 remains open.
