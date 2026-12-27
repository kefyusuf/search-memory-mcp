# Standalone qualification — issue #259

Latest actual application snapshot: [#286 Claude Code + DeepSeek follow-up](mcp-latency-v3.md), four resultful calls at **2,217 / 260 / 87 / 1,779 ms**, including one negative and one semantic cache hit. Model/API/process timing remains separate; historical failures and limitations are retained.

This directory records #259 qualification evidence. Real-model download, inference and network-isolated restart have been measured; actual application tests distinguish successful discovery from blocked tool-call phases. Existing hosted HOLD/NO-GO requirements are unchanged. See [the measured real-model report](model-results.v1.md) and [machine-readable evidence](model-evidence.v1.json).

Latest actual application snapshot: [#284 phase-aware MCP latency](mcp-latency-v2.md) and [receipt](mcp-latency-v2.json). Claude Code + DeepSeek completed four resultful calls at 3,485 / 726 / 105 / 2,501 ms; the phase/error contract and actual cache hits are explicit. The wider panel still missed its p95 target, and the prior adverse v1 observations are retained.

Latest separate provider-path timing evidence: [#282 actual MCP-client latency with DeepSeek](mcp-latency-v1.md) and [redacted machine-readable receipt](mcp-latency-v1.json). Installed Claude Code completed four real searches using the user-selected DeepSeek API; two returned results, two failed, and no resultful call was under five seconds. Model/API/client wall time is separated from MCP RPC duration; Cursor evidence is discovery-only. Historical #259 results below are preserved.

## Reproducible offline baseline

Use the project's supported Node runtime and lockfile dependencies, then:

```sh
npm ci
npm run build
npm run test:qualification
npm run eval:standalone -- --split tuning
npm run eval:standalone -- --split held-out
npm run qualify:clients
```

The scripts print JSON. Redirect reports to ignored `.cache/` when retaining local evidence. Neither runner reads user databases or calls search providers. Retrieval uses an in-memory SQLite index with embeddings disabled. The stdio runner starts the compiled package CLI with `CACHE_DB_PATH=:memory:` in an owned temporary directory, disables remote/local model loading through Transformers.js configuration before server startup, and disables reranking/cross-language translation. Normal background embedding warm-up therefore fails safely rather than downloading a model. This is an intentionally model-unavailable protocol exercise, not successful model inference. The runner removes only its own temporary directory after child exit.

`v1.json` has four project-authored documents and sixteen manually labelled queries (eight tuning, eight held-out), including English, Turkish, paraphrase, cross-language and answerless cases. Labels include exact supporting excerpts. These are diagnostic labels, not an independently reviewed benchmark. The held-out queries were defined separately and must not be used for tuning. They are visible in this repository and share the corpus/topics: this is not a secret or independently sampled test set. Before future tuning, freeze the version and record changes; a changed label/corpus needs a new version and baseline.

The report includes the fixture SHA-256, runtime, ordered unique sources, missing sources, supporting labels and source/excerpt attribution failures. Duplicate chunks cannot increase document recall. Ranking metrics apply only to positive cases; answerless empty-result counts are separate. Zero source-attribution failures means the returned excerpt occurs in its claimed source, not that an AI-generated answer is correct or fully supported. A successful exit means the evaluation and provenance assertions ran; it does not establish acceptable relevance. No new numeric quality gate is proposed here. Timing and memory are deliberately not fabricated by this deterministic baseline.

## Client compatibility evidence

`clients.v1.json` is the versioned requested-protocol/target-application matrix. The report records the installed SDK version, Node/OS/architecture, every requested and negotiated protocol version, tool count, schema validation, invalid-argument error, stdout framing and the actual shutdown path/exit outcome. It requests four published MCP versions and one unsupported version to observe fallback negotiation. The fallback probe understands the SDK's supported versions; an application that cannot accept the negotiated version must disconnect.

The raw stdio probe is a project test client, not Claude Desktop, Claude Code, Cursor or Windsurf. For each actual application, record its exact version, OS, launch configuration, artifact/commit, negotiated protocol and evidence for initialize/discovery, a local tool call, schema validation, in-flight cancellation, reconnect and shutdown before changing its matrix status from `unverified`. No application settings are edited automatically.

The automated cancellation assertion only verifies that an unknown-request cancellation notification does not break a subsequent ping/tool call. Existing `src/__tests__/mcp-protocol-compliance.test.ts` covers cancellation propagation with controlled dependencies. Neither establishes end-to-end cancellation of an in-flight real desktop operation. EOF is attempted first, followed by SIGTERM/SIGKILL only if necessary; the report records which path was needed rather than hiding escalation.

Sources: [MCP lifecycle/version negotiation and stdio shutdown](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle), [MCP cancellation](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/cancellation). These rules define the specific protocol assertions, not a blanket product certification.

## Explicit real-model qualification

These commands run only when requested and are not added to ordinary PR CI:

```sh
npm run build
npm run qualify:model -- --stage online --cache-dir .cache/259-models
npm run qualify:model -- --stage offline --cache-dir .cache/259-models
```

The default repository is the pinned multilingual embedding model. Pass `--repo <repo-from-MODEL_MANIFEST>` for each optional model. `online` can download full weights, records pinned repository metadata and upstream license provenance, exercises actual inference and hashes the files it loaded. `offline` restarts in a separate process with loader/direct fetch disabled and requires the saved receipt and complete cache. It is an application-level network block; the recorded Linux runs additionally used Docker `--network none` with a read-only cache.

To reproduce the container run from a source checkout, build the normal project Dockerfile as `search-memory-mcp-259-qualification:local`. In PowerShell, with `$root = (Get-Location).Path`, use:

```powershell
docker run --rm --name search-memory-mcp-259-offline --network none `
  --mount "type=bind,source=$root/.cache/259-models,target=/qualification-cache,readonly" `
  --mount "type=bind,source=$root/scripts,target=/app/scripts,readonly" `
  --mount "type=bind,source=$root/evals,target=/app/evals,readonly" `
  --mount "type=bind,source=$root/build,target=/app/build,readonly" `
  -e HF_HOME=/qualification-cache search-memory-mcp-259-qualification:local `
  node scripts/qualify-model.mjs --stage offline --cache-dir /qualification-cache
```

Repeat with `--repo` for each manifest entry, using a fresh container per model. Keep stdout as JSON and stderr separately. To combine paired reports, name them `259-model-<repo-with-slashes-replaced-by-double-hyphens>-final-online.json` and `...-final-offline.json`, then run `node scripts/summarize-model-qualification.mjs --reports-dir <directory> --output <new-json-file>`. The combiner refuses changed code/artifact identities between a pair, missing manifest files, unverified ONNX LFS checksums, changed embedding rankings or an offline network attempt.

The cache-path correction uses the registered repository and immutable revision, keeps the persisted embedding identity unchanged, and resolves a complete local snapshot directly so Transformers.js 4 does not discover tokenizer files under floating `main` on offline restart. Explicit `HF_HOME` is also passed as `cache_dir` for initial downloads. A missing/incomplete snapshot keeps the existing loading/retry behavior. This does not verify cache checksums on every application request; checksums are qualification evidence.

## Explicit actual-application qualification

Prepare new isolated configurations without replacing an existing directory:

```sh
npm run prepare:client-qualification -- --directory .cache/new-client-run --cache-dir .cache/259-models
```

This writes separate `claude-code`, `cursor`, `cursor-cli` and `cursor-cancel` folders with separate synthetic databases and receipts. Cursor folders contain valid inert disabled overrides for names found in the global MCP configuration; no original command, environment, header or credential is copied. CLI folders also have a separate `.isolated-cli` profile with narrowly scoped MCP permissions. The cancellation folder explicitly selects the response-latency fixture. Configuration preparation is not a passing test.

For Claude Code, run from its prepared folder with an authenticated installed CLI:

```sh
claude --restricted --strict-mcp-config --mcp-config mcp.json --setting-sources "" --tools "" --disable-slash-commands --no-session-persistence --max-budget-usd 0.35 --effort low --output-format stream-json --verbose --allowedTools "mcp__qualification__server_status,mcp__qualification__remember,mcp__qualification__recall,mcp__qualification__forget" -p "Use only qualification server_status, then remember a synthetic note in qualification-259, recall it and forget its returned id."
```

Do not use `--safe-mode` for this test: it disables even the explicitly supplied MCP server. The observed Claude Code run connected and discovered fourteen tools, then stopped on `429 usage_limit_reached`; no tool-call success is claimed.

For Cursor CLI, initialize and commit the prepared `cursor-cli` folder as its own disposable Git repository if the client otherwise selects a parent checkout. The generated `.gitignore` excludes databases, wire logs and isolated account/session state. After user authentication, run from that folder in PowerShell:

```powershell
$env:CURSOR_CONFIG_DIR = (Join-Path (Get-Location).Path '.isolated-cli')
cursor-agent --trust mcp enable qualification
cursor-agent --trust mcp list-tools qualification
cursor-agent --trust --approve-mcps --allowed-tools 'mcp_tool_call,get_mcp_tools_tool_call' --print --output-format stream-json 'Use only qualification MCP. Call server_status, remember a synthetic note in qualification-259, recall it, then forget its returned id. No other actions.'
```

Only the four named MCP operations are allowed; file/shell/web operations are denied. In this test profile, explicitly disable shadow names with `cursor-agent --trust mcp disable <name>` if the installed client also uses a separate disabled-server list. A disabled-only object is invalid in the tested legacy CLI, so every override retains a harmless command definition. No original global configuration or hosted account/team/billing setting is changed. The session tool selectors are version-specific internal selectors confirmed on CLI 2026.09.10-fd3934a, not a universal interface promise. `--trust` selects the new known test folder; no broad `--force`/`--yolo` mode was used.

Actual status/remember/recall/forget calls passed in this setup and a read-only SQLite check verified note deletion. The executable version differs from the generic wire `clientInfo.version`; both are recorded. Private application streams may contain thinking, account/session metadata or tool text; only the redacted evidence is committed.

For cancellation, use the separate `cursor-cancel` folder/profile. It holds the first real status response for 60 seconds and logs `fixture-response-held`. While the native CLI is waiting on that response, interrupt its terminal with Ctrl+C. The measured run observed SIGINT, discarded the held response and left no task observer/server processes. Restore the MCP command from `qualification-delay.mjs` to `trace-stdio.mjs`, then start a fresh CLI session and call status again; the measured recovery passed. Three deterministic gate tests cover ordering, targeted cancellation and no delivery after close. This is transport latency after actual read-only work completed, not simulated inference or proof of active model/provider preemption. No `notifications/cancelled` frame was observed on this CLI process-exit path.

For desktop Cursor, open the separate prepared `cursor` folder and use that application's MCP controls to enable this server. Exercise status and synthetic remember/recall/forget, then cancellation of a pending operation, restart and shutdown while the observer captures evidence. Verify actual RPC calls rather than relying on assistant prose. Installed Claude Desktop and Windsurf remain unqualified until equivalent application evidence exists; version inventory alone is insufficient.

## Qualification limits

Reuse [the model manifest and Stage 2–4 plan](../../docs/model-lifecycle.md). For each runtime role, record pinned repo/revision, license/attribution, actual loaded artifacts (including tokenizer/config and every ONNX shard), sizes and checksums, successful finite inference and a separate-process offline restart with egress disabled. Availability probes alone do not satisfy this requirement. A cache hit or mocked vector is not inference evidence.

Compare FTS and actual hybrid retrieval on this identical versioned corpus and selected split. Fail the real run if embedding/native-vector initialization silently falls back to FTS. Record model/embedding identity, per-query source correctness, ranking metrics, cold model initialization/first-query and warm latency, process peak RSS, cache size and the offline restart result. Clarify that a process-cold start is not proof of an empty OS file cache. Include the already documented 512-character embedding input truncation in interpretation. Keep full model downloads and actual-client runs explicit; they are not part of this PR's deterministic CI commands.

The model stages and actual Cursor CLI calls/process-interruption/restart are recorded with precise boundaries. Classifier/translation inference shape is not a gold-language quality evaluation. Other applications and modes remain unqualified as stated in the matrix. #259 stays open until the implementation PR merges; raw protocol success or installed application inventory is never substituted for actual application tool-call success.
