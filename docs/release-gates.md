# Release-Gate Backlog & Decision Sequence (L1 Local vs. Hosted L3)

Updated: 2026-12-10 · Related: [#209](https://github.com/kefyusuf/search-memory-mcp/issues/209), [production-roadmap.md](production-roadmap.md), [development-status.md](development-status.md), [ADR-0002](adr/0002-public-service-boundaries.md), [ADR-0005](adr/0005-hosted-pilot-architecture.md).

This document separates release gates for the shipped **L1 local stdio package** from **synthetic hosted acceptance**, an **invited hosted pilot**, and **public multi-tenant L3**. It records real issue states and keeps **TR-02 HOLD** and **Public L3 NO-GO** intact until real-environment operational evidence and explicit maintainer sign-off exist.

---

## 1. Release-Gate Matrix

| Gate                                | Target Audience                                                                    | Current Status                         | Blocking Prerequisites                                                                                                                                                                                                                                        | Verification Owner                      |
| ----------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| **G1: L1 Local Package Release**    | Individual developers (`npx search-memory-mcp` over stdio)                         | **READY** (pending version bump & tag) | All CI required checks green (`test`, `test-windows`, `verify-postgres`, `image`), `npm run check:models`, `eval:quality`, `eval:retrieval`, `smoke:mcp`, `verify-pack.mjs`, `npm audit --audit-level=moderate`                                               | Maintainer (`@kefyusuf`) + automated CI |
| **G2: Synthetic Hosted Acceptance** | Internal CI / staging verification (no external users)                             | **PASSING**                            | Real Postgres 17 membership/audit/migration/restore verifiers, hosted ingress/CORS/stateless HTTP tests, tenant isolation & quota tests, Trivy 0 HIGH/CRITICAL container scan                                                                                 | Automated CI (`ci.yml`, `docker.yml`)   |
| **G3: Invited Hosted Pilot**        | Small invited cohort (capped tenants/workspaces, API-backed search providers only) | **HOLD**                               | G2 passing + **real-environment P0-02/D2-E1..E5 backup/restore drill**, external HTTPS TLS termination, deployment-owned secrets & key rotation runbook, real-model Stage 2–4 offline qualification (`docs/model-lifecycle.md`), maintainer go-decision       | Maintainer (`@kefyusuf`) + Platform/Ops |
| **G4: Public Multi-Tenant L3**      | Internet-facing self-serve multi-user service                                      | **NO-GO**                              | G3 exit criteria met + **TR-02 real operational recovery sign-off**, distributed/durable quota & spend ceilings (beyond single-process SQLite/in-memory admission), external IdP/OIDC integration, abuse/IP edge protection, incident response & audit export | Maintainer (`@kefyusuf`)                |

---

## 2. Issue-to-Gate Mapping (Actual Issue States)

Every technical and governance issue from the audit backlog is mapped below to its affected gate(s), prerequisites, and verified landing state.

| Issue                                                            | Scope                                                                                                      | Affected Gate(s) | Status (Merged PR) | Verification Owner                          |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------- | ------------------ | ------------------------------------------- |
| [#169](https://github.com/kefyusuf/search-memory-mcp/issues/169) | Per-request hosted tool facades & tenant isolation                                                         | G2, G3, G4       | Closed (PR #215)   | CI (`hosted-http-auth`, `workspace-*`)      |
| [#170](https://github.com/kefyusuf/search-memory-mcp/issues/170) | Hosted `index_url` SSRF/quota & workspace scoping                                                          | G2, G3, G4       | Closed (PR #216)   | CI (`workspace-knowledge`, `ssrf`)          |
| [#171](https://github.com/kefyusuf/search-memory-mcp/issues/171) | Browser egress proxy & CDP document budget hardening                                                       | G1, G2, G3, G4   | Closed (PR #217)   | CI (`verify-browser-egress-proxy`)          |
| [#172](https://github.com/kefyusuf/search-memory-mcp/issues/172) | Hosted JWT `kid` / key-ring & scope hardening                                                              | G2, G3, G4       | Closed (PR #223)   | CI (`jwt-authorization`)                    |
| [#173](https://github.com/kefyusuf/search-memory-mcp/issues/173) | Admin panel CSRF, CSP, security headers & rate limiting                                                    | G2, G3, G4       | Closed (PR #218)   | CI (`provisioning`)                         |
| [#174](https://github.com/kefyusuf/search-memory-mcp/issues/174) | Routing profile v3 `marginalia` ordering & parser fixes                                                    | G1, G2           | Closed (PR #219)   | CI (`hygiene-regression`, `search`)         |
| [#175](https://github.com/kefyusuf/search-memory-mcp/issues/175) | Docker non-root/capabilities hardening & Node runtime alignment                                            | G1, G2, G3       | Closed (PR #224)   | CI (`docker-hardening`, `image`)            |
| [#176](https://github.com/kefyusuf/search-memory-mcp/issues/176) | CI/CD hardening: CodeQL, Trivy, SBOM/provenance, coverage & eval floors                                    | G1, G2, G3, G4   | Closed (PR #229)   | CI (`ci.yml`, `docker.yml`, `release.yml`)  |
| [#177](https://github.com/kefyusuf/search-memory-mcp/issues/177) | Package metadata, binary smoke & tarball verification                                                      | G1               | Closed (PR #225)   | CI (`verify-pack.mjs`, `smoke:mcp`)         |
| [#178](https://github.com/kefyusuf/search-memory-mcp/issues/178) | End-to-end `AbortSignal`, JSON-RPC `-32602`, Zod schemas & `outputSchema`                                  | G1, G2, G3       | Closed (PR #230)   | CI (`structured-output-tools`, `smoke:mcp`) |
| [#179](https://github.com/kefyusuf/search-memory-mcp/issues/179) | Graceful shutdown draining, structured logs, `/healthz`, `/readyz`, `/metrics`                             | G1, G2, G3, G4   | Closed (PR #231)   | CI (`observability`, `hosted-http-auth`)    |
| [#180](https://github.com/kefyusuf/search-memory-mcp/issues/180) | Monotonic limiters, per-scope hosted quotas, byte-bounded cache, single-flight                             | G1, G2, G3, G4   | Closed (PR #232)   | CI (`perf-tenant-limits-resources`)         |
| [#181](https://github.com/kefyusuf/search-memory-mcp/issues/181) | Document extraction bounds & error masking                                                                 | G1, G2           | Closed (PR #220)   | CI (`documents`, `tool-error-masking`)      |
| [#182](https://github.com/kefyusuf/search-memory-mcp/issues/182) | Docs sync (`README`, `CHANGELOG`, `SECURITY`, `CODE_OF_CONDUCT`, `.env.example`, governance)               | G1, G3           | Closed (PR #242)   | Maintainer + CI (`lint`, `format:check`)    |
| [#186](https://github.com/kefyusuf/search-memory-mcp/issues/186) | Entity graph & knowledge rollback atomicity                                                                | G1, G2           | Closed (PR #221)   | CI (`workspace-knowledge`, `entity-graph`)  |
| [#187](https://github.com/kefyusuf/search-memory-mcp/issues/187) | SQLite startup `PRAGMA quick_check`, disposable-cache recovery & corrupt-row pruning                       | G1, G2, G3       | Closed (PR #233)   | CI (`sqlite-durability`)                    |
| [#189](https://github.com/kefyusuf/search-memory-mcp/issues/189) | `forget_document`, `clear_cache`, `PRAGMA secure_delete`, `/admin/workspaces/purge`                        | G1, G2, G3, G4   | Closed (PR #234)   | CI (`provisioning`, `cache-memory-tools`)   |
| [#190](https://github.com/kefyusuf/search-memory-mcp/issues/190) | RFC 9309 `robots.txt`, `429`/`Retry-After` host cooldowns & ToS disclosures                                | G1, G2, G3, G4   | Closed (PR #235)   | CI (`politeness-robots`)                    |
| [#192](https://github.com/kefyusuf/search-memory-mcp/issues/192) | Idempotent advisory-locked Postgres migrations (`migrate:hosted`) & startup check                          | G2, G3, G4       | Closed (PR #236)   | CI (`verify-postgres`)                      |
| [#193](https://github.com/kefyusuf/search-memory-mcp/issues/193) | Stateless Streamable HTTP (`405` on `GET`/`DELETE`), CORS preflight & `nosniff`                            | G2, G3, G4       | Closed (PR #237)   | CI (`hosted-streamable-http`)               |
| [#194](https://github.com/kefyusuf/search-memory-mcp/issues/194) | Postgres TLS enforcement & pool bounds                                                                     | G2, G3, G4       | Closed (PR #222)   | CI (`verify-postgres`, `provisioning`)      |
| [#195](https://github.com/kefyusuf/search-memory-mcp/issues/195) | Complete `docs/hosted-env.md`, Supported Versions, `THIRD-PARTY-NOTICES.md`, `server.json` `repository.id` | G1, G3           | Closed (PR #243)   | Maintainer + CI (`verify-pack.mjs`)         |
| [#197](https://github.com/kefyusuf/search-memory-mcp/issues/197) | 32-case gated retrieval baseline, `precisionAtK` denominator fix, `bySplit` reporting                      | G1, G2, G3       | Closed (PR #238)   | CI (`eval:retrieval`, `eval:quality`)       |
| [#198](https://github.com/kefyusuf/search-memory-mcp/issues/198) | `WebSearchServer.close()`, strict TS/Biome, scraper dedup & script hygiene                                 | G1, G2           | Closed (PR #239)   | CI (`typecheck`, `lint`, `test:coverage`)   |
| [#208](https://github.com/kefyusuf/search-memory-mcp/issues/208) | Immutable model manifest (40-char SHAs) & persisted `embedding_identity` isolation                         | G1, G2, G3, G4   | Closed (PR #241)   | CI (`model-lifecycle`, `check:models`)      |
| [#210](https://github.com/kefyusuf/search-memory-mcp/issues/210) | Opt-in Webz.io News Search provider (`WEBZ_API_TOKEN`)                                                     | G1, G2           | Closed (PR #240)   | CI (`webz-provider`)                        |

---

## 3. Critical Path & Decision Sequence

```text
[1] L1 Local Release (G1) ──► Can ship immediately after version bump & tag.
                               (Independent of hosted operational drills.)

[2] Synthetic Hosted Acceptance (G2) ──► Complete in CI.
       │
       ▼
[3] Real-Environment Operational Drills (P0-02 / D2-E1..E5 + Model Stages 2–4)
       │  • Provision isolated staging Postgres + SQLite host with real TLS & secrets
       │  • Execute physical backup/restore + revoked-principal denial across live host
       │  • Verify warmed offline model readiness (HF_HUB_OFFLINE=1)
       │  • Maintainer sign-off to lift G3 HOLD
       ▼
[4] Invited Hosted Pilot (G3) ──► Capped cohort, API-backed providers only, stop criteria active.
       │
       ▼
[5] L3 Scale & Governance Prerequisites ──► Distributed quotas/storage, OIDC IdP, TR-02 sign-off.
       │  • Maintainer sign-off to lift Public L3 NO-GO
       ▼
[6] Public Multi-Tenant L3 (G4)
```

---

## 4. Operational Evidence vs. Synthetic CI (HOLD / NO-GO Preservation)

Synthetic CI (`verify-postgres`, `test:restore-authorization`, `test:hosted-ingress`, `test:activation-fencing`, `eval:quality`, `eval:retrieval`) proves code correctness against ephemeral local containers. It does **not** substitute for real-environment operational evidence:

- **P0-02 (Hosted Recovery):** Synthetic SQLite/Postgres restore drills pass, but real-environment backup automation, off-host snapshot storage, and live restore timing remain **PARTIAL** until executed on staging infrastructure.
- **D2-E1..E5 (Operator Authority Drill):** Synthetic acceptance passes; real-environment execution with separate human operator and approver records remains **OPEN**.
- **TR-02 (Production Restore Acceptance):** Remains **HOLD** until real-environment restore evidence is recorded.
- **Public L3 Launch:** Remains **NO-GO** until G3 exit criteria and TR-02 are signed off by `@kefyusuf`.

---

## 5. Local-Release Scope & Hosted-Distribution Caveats

- **Shipped L1 product:** `search-memory-mcp` over stdio for a single local user. All 14 tools, local SQLite storage, and optional API providers are supported.
- **Pre-pilot hosted code (`build/hosted/*`, `migrations/`):** Included in the repository and npm package for staging/internal pilot evaluation only. It is **not** advertised or supported as a public-ready multi-tenant SaaS deployment.
- **Provider compliance:** Free HTML scrapers are experimental for personal local use; any hosted deployment (G3/G4) must disable scrapers and configure API-key providers (`BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY`, `EXA_API_KEY`, `WEBZ_API_TOKEN`) or self-hosted `SEARXNG_BASE_URL` with `RESPECT_ROBOTS_TXT=true`.

---

## 6. Invited-Pilot (G3) Entry, Exit, and Stop Criteria

### Entry Criteria (must all pass before inviting first pilot user)

1. All G2 CI gates green on the release commit, including Trivy 0 HIGH/CRITICAL CVEs and 36/36 pinned model artifacts verified (`npm run check:models`).
2. Real-environment staging deployment passes P0-02/D2-E1..E5 backup/restore drill and Stage 2–4 model qualification (`HF_HUB_OFFLINE=1` restart).
3. Only API-backed or self-hosted search providers enabled (`SEARCH_PROVIDERS` contains no public scrapers); `RESPECT_ROBOTS_TXT=true`; `TRACE_SEARCHES=false`.
4. Explicit admission & rate caps configured (`HOSTED_ADMIT_*`, `HOSTED_RATE_*`, `HOSTED_ADMIN_RATE_*`), HTTPS TLS verified, and `/admin` bound to loopback/private network only.

### Exit Criteria (before considering L3 investment)

1. **Quality:** Offline quality test split maintains `nDCG@5 >= 0.95` and `MRR >= 0.95`; retrieval baseline maintains `MRR >= 0.85` and `recall@5 >= 0.85`; zero cross-tenant leakage incidents.
2. **Reliability & Cost:** p95 non-browser tool latency `< 2s`, RSS memory stays within configured container ceiling under sustained load, and per-tenant upstream API spend remains within pilot budget.
3. **User Need:** Documented pilot feedback from active invited teams confirming sustained weekly usage and willingness to adopt hosted MCP over local stdio.

### Automatic Stop / Rollback Triggers (halt pilot immediately)

- Any confirmed or suspected cross-tenant data exposure, privilege escalation, or revoked-token acceptance.
- Uncontrolled upstream provider billing spike or sustained `5xx` error rate `> 5%` over 15 minutes.
- SQLite integrity failure (`PRAGMA quick_check`) or unrecoverable migration/restore error.

---

## 7. Maintainer Approval Sign-Off

| Decision                                                            | Required Approver | Current State              |
| ------------------------------------------------------------------- | ----------------- | -------------------------- |
| Release-gate sequence & G1/G2/G3/G4 separation                      | `@kefyusuf`       | Proposed (PR closing #209) |
| Lift G3 Invited Pilot HOLD (after real staging P0-02/D2 drill)      | `@kefyusuf`       | **HOLD**                   |
| Lift G4 Public L3 NO-GO (after G3 exit + TR-02 + distributed scale) | `@kefyusuf`       | **NO-GO**                  |
