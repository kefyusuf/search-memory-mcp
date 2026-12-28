# Provider-empty and continuation exhaustion — issue #306

Source: user request after merging #305 at `b8bdcaf`.

## Prespecified diagnosis

One fixed metadata-only investigation, **maximum 12 free HTTP transport attempts** including redirects, no paid API/model call. q005/q007 are taken unchanged from `wider-repeat-v1.jsonl`, with their explicit English locale/header. Bing request order is q005 encoded-space, q007 form-space, q005 form-space, q007 encoded-space: the `q` value must decode identically, no market/header/identity change. This small reverse-order parameter observation can reveal structure differences, not establish broad causal availability or relevance.

Then inspect the normal Marginalia initial/one-shot continuation for q005/q007, respecting the parsed same-origin upstream wait and original 2,500-ms owned deadline. Requests are sequential and explicitly paced at least 1,500 ms between diagnostic page starts; continuation may therefore wait longer than production's requested minimum. This is structure/state diagnosis, not native latency evidence. Stop further calls to a provider after any challenge, unrecognized response, HTTP/transport error or Retry-After; record skips rather than rotate identity, repeat a challenge or shorten cooldown.

Retain only query IDs, variant/phase, status/classification, counts/selectors, hashes, same-query booleans and server-cookie presence counts. Never export raw HTML, query/result text/URLs, header/cookie values or continuation URLs/tokens. Cookie presence is an observation, not an instruction to solve a challenge. Diagnostic headers and guarded transport match the adapter. Do not rerun to select favorable outcomes. All skipped/failed outcomes remain explicit.

Choose the product correction from the observations and deterministic tests, preserving genuine empty/challenge distinction, health/cooldown, waits, original deadlines, cancellation, request budgets, same-origin/SSRF guards and result/source honesty. Keep the earlier #304 27/30 evidence unchanged. Live diagnosis and later performance validation have separate scopes and counters.
