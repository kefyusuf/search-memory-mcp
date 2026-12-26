# Standalone qualification — issue #259

This is the first evidence increment for #259. It does not complete real-model or desktop-client qualification. Existing hosted HOLD/NO-GO requirements are unchanged.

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

## Remaining explicit qualification runs

Reuse [the model manifest and Stage 2–4 plan](../../docs/model-lifecycle.md). For each runtime role, record pinned repo/revision, license/attribution, actual loaded artifacts (including tokenizer/config and every ONNX shard), sizes and checksums, successful finite inference and a separate-process offline restart with egress disabled. Availability probes alone do not satisfy this requirement. A cache hit or mocked vector is not inference evidence.

Compare FTS and actual hybrid retrieval on this identical versioned corpus and selected split. Fail the real run if embedding/native-vector initialization silently falls back to FTS. Record model/embedding identity, per-query source correctness, ranking metrics, cold model initialization/first-query and warm latency, process peak RSS, cache size and the offline restart result. Clarify that a process-cold start is not proof of an empty OS file cache. Include the already documented 512-character embedding input truncation in interpretation. Keep full model downloads and actual-client runs explicit; they are not part of this PR's deterministic CI commands.

Until these runs and actual client versions are evidenced, #259 remains open. This increment must not be described as real hybrid, model qualification or desktop compatibility success.
