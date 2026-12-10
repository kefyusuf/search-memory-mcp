# Security Policy

## Supported Versions

Releases follow semantic versioning via `v*` git tags published to npm and GHCR. Security fixes are released on the latest published minor line (`main`); older minor versions are not backported — users should upgrade to the latest release.

| Version | Supported          | Notes                                                 |
| ------- | ------------------ | ----------------------------------------------------- |
| `1.2.x` | :white_check_mark: | Current published minor line; receives security fixes |
| `1.1.x` | :x:                | Upgrade to `1.2.x`                                    |
| `1.0.x` | :x:                | Upgrade to `1.2.x`                                    |

## Reporting a Vulnerability

Please report security vulnerabilities privately using GitHub Private Vulnerability Reporting:

- **Private Security Advisory:** https://github.com/kefyusuf/search-memory-mcp/security/advisories/new
- **Non-sensitive security questions:** Open a GitHub Issue only when no exploit details, secrets, or sensitive proof-of-concept payloads are included.

Do not include secrets, private tokens, or credentials in any report.

### Disclosure & Response SLA

- **Acknowledgement:** within 72 hours of submission.
- **Initial triage & severity assessment:** within 7 days.
- **Coordinated disclosure:** within 90 days (or earlier once a fix is released).

## Current Security Notes

The server includes SSRF protection for `fetch_content` and `index_url`, rate limiting for public MCP tools, and no requirement for external API keys.

Fetched web content is treated as untrusted. Before a page is cached or returned, the server removes text a reader cannot see (the `hidden` attribute, `aria-hidden="true"`, `<template>`, and inline `display:none`, `visibility:hidden`, `opacity:0` or `font-size:0`; styles from stylesheets are not evaluated) and strips zero-width, bidi-control and Unicode tag characters, which are common carriers for hidden instructions. Text output from `web_search`, `fetch_content`, `research`, `index_url`, and `search_index` is wrapped in an `<untrusted_web_content>` marker with a note that it is data, not instructions, and the content cannot close that marker; structured JSON outputs carry an explicit `untrustedContentNotice` field. Tool descriptions repeat the warning. These measures reduce indirect prompt injection; they do not prevent it, so clients should still confirm sensitive actions.

Local file reading in `ingest_document` is disabled by default. It reads only files whose real path (after resolving symlinks) is inside a directory listed in `INGEST_ALLOWED_DIRS`, never hidden files or files inside hidden folders, and nothing above 25 MB. Only list directories whose contents you are willing to put into the knowledge base, because an agent can be instructed by untrusted web content to call this tool.

Dependency security is enforced in CI with `npm audit --audit-level=moderate`; moderate-or-higher findings fail the CI job.

The project uses the maintained `@huggingface/transformers` package for local model pipelines. Two npm overrides keep transitive native/archive dependencies on patched releases:

- `sharp` is pinned to `0.35.5` to address libheif advisories (GHSA-rgj7-g3m4-5g8c, GHSA-2jg2-4ch7-h545).
- `adm-zip` is pinned to `0.6.1` to address symlink-extraction and memory-allocation advisories.

Remove these overrides when the corresponding upstream dependency ranges include patched versions and the blocking audit remains clean without local intervention.

## Hosted HTTP, JWT & Admin Boundaries (Pre-Pilot)

Compiled hosted-server modules (`build/hosted/*`) ship in the repository and npm package as pre-pilot infrastructure; public multi-tenant L3 remains **NO-GO** (see `docs/development-status.md`). When operated in hosted mode:

- **Ingress authentication:** Strict `Host` verification, HTTPS `Origin` allowlisting with CORS preflight handling, stateless `POST`-only MCP resource enforcement (`GET`/`DELETE` return `405`), `X-Content-Type-Options: nosniff`, `at+jwt` signature verification via `JwtVerificationKeyRing`, and live PostgreSQL membership checks (`PostgresMembershipResolver`).
- **Tenant isolation:** Every SQLite store (memory, knowledge, entity graph, semantic/content cache), in-memory page cache, and search/fetch rate limiter is scoped by `(execution_mode, tenant_id, workspace_id)`. Local filesystem ingestion (`ingest_document` `path`) is disabled in hosted mode.
- **Admin provisioning surface:** Runs on a separate operator port protected by a dedicated bearer token (never accepted on the MCP port), strict CSRF/same-origin checks, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, restrictive CSP, and optional sliding-window rate limiting.

## Outbound network boundary (v1.0.3 scope)

The HTTP content-fetch path uses connection-time DNS/IP checks and rejects private or otherwise disallowed network destinations, including IP-literal URLs. The Playwright Chromium path uses an ephemeral HTTP/CONNECT proxy bound to `127.0.0.1`; its outgoing socket destinations receive the same connection policy. Chromium service workers are blocked and its QUIC/non-proxied WebRTC UDP pathways are restricted. The browser fails rather than silently falling back to direct HTTP connections when the proxy becomes unavailable.

This protection is **not a general-purpose sandbox** or a guarantee that every form of browser/OS network activity is intercepted. The local proxy is **not authenticated**; other processes on the same machine may be able to connect to it. Do not rely on it as a trust boundary between local users or mutually untrusted processes. For hostile inputs, operate the MCP server with least-privilege network/container policies appropriate to the deployment. Linux, production Docker and Windows Chromium cases were tested, but untested protocols and configurations remain tracked in [Issue #54](https://github.com/kefyusuf/search-memory-mcp/issues/54).

## Third-party reader fallback

`READER_FALLBACK_URL` is unset by default. When it is set, URLs that cannot be fetched directly are sent to that service, which then sees which pages you read. Only the URL is sent, after the same public-address check as direct fetches; its response is treated as untrusted web content.

## Scraping & Provider Terms of Service

HTML-scraped search providers (`duckduckgo`, `bing`, `brave` web, `google`, `yahoo`, `marginalia`) are provided on an experimental basis for local personal use. Automated scraping may conflict with upstream Terms of Service (ToS). Operators running the hosted server should disable scraped providers and use API-backed providers (`BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY`, `EXA_API_KEY`) or self-hosted SearXNG, keep `RESPECT_ROBOTS_TXT=true` (the hosted default), and review upstream ToS before pilot onboarding.
