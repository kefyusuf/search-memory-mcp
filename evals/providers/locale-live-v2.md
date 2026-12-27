# Locale-aware live provider refresh — issue #272

## Exact measured scope

After #271 merged, the unchanged three-query [baseline-v1.jsonl](baseline-v1.jsonl) was run **once** against Bing and **once** through the existing default order `duckduckgo,marginalia,bing`. These are new live observations using version-2 resolved-locale metadata, not relabeled historical receipts. No retry was made to obtain a positive sample.

- Tested source commit: `a5187656ae1b8a6345f5ab55df48c60791ff6b16`.
- Corpus SHA-256: `aefc8b2892f2d6a8d8b1f04472d5cbde9495d5587de7300606fd1e52a90f0187`.
- Environment: Windows x64, Node 24.22.0, 2026-12-27 local time.
- Bing UTC interval: 07:26:01.539–07:26:06.054; fallback: 07:26:08.495–07:26:23.689.
- Each invocation: concurrency one, 1,500 ms pacing between provider invocations, one repetition, three public queries. HTTP caps: Bing four, fallback twelve; actual usage three and nine respectively, **twelve total under the combined sixteen-request allowance**. No budget rejection or network failure was recorded; upstream challenge errors are separate provider outcomes.
- Paid API-request cost ceiling: USD 0. Only keyless adapters were selected. Host/network/resource costs are excluded. No model download, user/production database, hosted setting or routing change was involved.

Exact receipts: [Bing](locale-live-v2-bing.json), [default fallback](locale-live-v2-default-fallback.json). They preserve per-attempt/run timestamps, code/corpus hashes, locale source/header/market, outcome counts, HTTP accounting and configured cost limits. Provider attempts and HTTP requests are different units: a provider can make additional guarded hops. This run did not trace the reason for each extra hop.

## Resolved fixture languages and outcomes

| Query ID | Explicit language / market | Accept-Language           | Standalone Bing | Default fallback winner                 |
| -------- | -------------------------- | ------------------------- | --------------- | --------------------------------------- |
| q001     | `en` / `en-US`             | `en-US,en;q=0.9`          | 10 results      | Marginalia, 10 results                  |
| q002     | `tr` / `tr-TR`             | `tr-TR,tr;q=0.9,en;q=0.7` | 10 results      | Bing, 10 results after Marginalia empty |
| q003     | `en` / `en-US`             | `en-US,en;q=0.9`          | 10 results      | Marginalia, 10 results                  |

Every attempt and logical run has `locale.source = fixture`. All recorded locales were checked against the fixed input labels, including q002's ASCII Turkish query, and all implementation hashes matched the executed build. This verifies the resolved configuration passed to the adapter. It does not independently establish the upstream's geographic behavior, response language or relevance. Raw query/result text, destination URLs, request headers containing credentials, response tokens and personal paths are not published.

| Indicator                                              | Bing isolated | Default fallback |
| ------------------------------------------------------ | ------------- | ---------------- |
| Resultful logical runs                                 | **3/3**       | **3/3**          |
| Empty / exhausted-error logical runs                   | 0 / 0         | 0 / 0            |
| Actual provider attempts                               | 3             | 7                |
| HTTP requests / configured cap                         | 3 / 4         | 9 / 12           |
| Recovery-after-error logical runs                      | 0             | 3                |
| Logical runs without any provider error                | 3             | 0                |
| Resultful logical-run p95 including intentional pacing | 1,887 ms      | 6,772 ms         |

The fallback recovered from DDG challenge errors on all three queries. DDG: three attempts, three `challenge` errors, no clean-empty or successful outcome. Marginalia: three attempts, two resultful and one empty. Bing: one resultful fallback attempt. No cooldown skip occurred in this small sample. Resultful recovery must not be represented as error-free provider operation.

Provider attempt latency excludes intentional benchmark pacing: Bing standalone p50/p95 375/776 ms; fallback DDG 417/721 ms, Marginalia 1,353/2,056 ms and Bing 480/480 ms. Logical-run latency includes pacing and fallback waiting. With only three observations, tail percentiles are descriptive, not stable estimates.

## Historical comparison and limits

[The #268/#269 snapshot](bing-request-v1.md) reported standalone Bing 2/3 and default fallback 3/3, with fallback p95 6,374 ms and ten HTTP requests. This refresh reports 3/3 and 3/3, p95 6,772 ms and nine fallback HTTP requests. The historical version-1 evidence did not record the corrected explicit two-letter locale resolution; it remains unchanged and is not retrospectively locale-qualified.

Both locale handling and observation time differ. The changed result for the English-labeled q003 also demonstrates why the improvement cannot be assigned solely to the Turkish-label correction. No controlled claim of causality, increased general availability or multilingual relevance follows from these two tiny samples. Existing DDG challenge and other provider limitations remain.

The earlier **proposed, unadopted** 5,000 ms fallback p95 target remains **unmet** by the 6,772 ms observation, including benchmark pacing. It is not silently relaxed or converted into a passing gate. Three successful queries do not establish an uptime/quality SLA or public/hosted release readiness. This increment updates evidence only; production behavior and all existing release requirements are unchanged.

## Reproduce explicitly

```powershell
npm run build
$env:SEARCH_PROVIDERS = 'bing'
npm run benchmark:providers -- --live --max-requests 4 --concurrency 1 --limit 3 --repeats 1 --delay 1500 --mode isolated --json new-locale-bing.json evals/providers/baseline-v1.jsonl
$env:SEARCH_PROVIDERS = 'duckduckgo,marginalia,bing'
npm run benchmark:providers -- --live --max-requests 12 --concurrency 1 --limit 3 --repeats 1 --delay 1500 --mode fallback --json new-locale-fallback.json evals/providers/baseline-v1.jsonl
```

Each command has its own independent cap and requires a new output file. For this refresh, first outcomes were retained without rerunning to obtain successes. No live command is added to CI. Local verification for this documentation/evidence increment used the existing 26 focused benchmark tests, sixteen deterministic qualification checks, build and receipt identity/locale/budget/privacy checks. Full project tests continue through existing CI. The language contract is documented in [locale-labels-v2.md](locale-labels-v2.md).
