# Single-DOM provider validation and under-five-second snapshot — issue #276

## Implementation and deterministic evidence

The Bing/DDG adapters previously constructed one JSDOM to parse results and a second to classify the same HTML response. Their parsers now accept an optional document validator, invoked before the existing `withDom` owner closes the document. Provider adapters validate that same document. The legacy one-argument parser calls and the separate HTML validation wrapper used by diagnostics remain available.

Result fields, decoding/filtering, structural challenge/unknown-page classification and the existing immediate challenge cooldown are preserved. Successful results, explicit empties, active verification forms and unknown markup each construct and close **one DOM instead of two**. Validator exceptions also close the owner document. Ten regressions verify actual construction/close counts and unchanged outcomes; existing parser, cancellation, challenge and cooldown suites remain in force. No regex shortcut weakens structural validation and no JSDOM script/resource execution is enabled.

The optimization removes known duplicate allocation/parsing work. It does not change provider order, headers, endpoints, request caps, concurrency, benchmark pacing, upstream wait instructions, cooldown timing or the latency denominator.

## Bounded live observation

The unchanged three-query [public corpus](baseline-v1.jsonl) was run once through `duckduckgo,marginalia,bing` on Windows/Node 24.22.0 at 2026-12-27 09:30:09.074–09:30:20.336 UTC. The full verification suite finished before this run; it did not overlap the live interval. This remains a shared-workstation observation rather than a dedicated-host experiment.

Receipt: [single-dom-v1-fallback.json](single-dom-v1-fallback.json). Concurrency one, 1,500 ms pacing, one repetition, cap twelve HTTP requests, actual **eight**, no budget rejection/network failure. Paid API-request ceiling USD 0; host/network costs excluded. Exact corpus/code hashes, resolved locale/header/source and original outcomes/timestamps are retained. Supplemental parser/adapter/health/executor identities were captured after execution from the unchanged build and are marked separately from in-run CLI identities.

| Query / resolved market | DDG                  | Winner / parsed results          | Full run ms | Measured pacing ms | Excluding pacing ms |
| ----------------------- | -------------------- | -------------------------------- | ----------- | ------------------ | ------------------- |
| q001 / en-US            | challenge            | Marginalia / 10                  | 3,779       | 1,504              | 2,275               |
| q002 / tr-TR            | backoff, no dispatch | Bing / 10 after Marginalia empty | 4,499       | 3,007              | 1,492               |
| q003 / en-US            | backoff, no dispatch | Marginalia / 10                  | 2,984       | 1,512              | 1,472               |

All **3/3 queries** remained resultful, ten parsed results each. DuckDuckGo made one challenged upstream invocation; two later admissions were skipped locally. There are seven attempt records but five dispatched provider invocations; HTTP hops are counted separately. No access block was bypassed, no paid API/model download occurred, and no user/production database or hosted setting was involved. Raw pages, query/result text, destination URLs, response tokens, authorization headers and personal paths are not published.

## Original-denominator objective

| Indicator                               | Previous [challenge-cooldown snapshot](challenge-cooldown-v1.md) | This snapshot |
| --------------------------------------- | ---------------------------------------------------------------- | ------------- |
| Resultful queries                       | 3/3                                                              | 3/3           |
| p95 **including** benchmark pacing      | 5,066 ms                                                         | **4,499 ms**  |
| p95 excluding measured benchmark pacing | 2,049 ms                                                         | 2,275 ms      |
| HTTP requests                           | 6                                                                | 8             |
| DDG challenge / backoff records         | 1 / 2                                                            | 1 / 2         |

The requested under-5,000-ms objective is met **in this bounded sample using the original including-pacing metric**, with 501 ms margin. Pacing was not reduced or removed to obtain that result, and no failed sample was discarded/retried to obtain a pass. Historical receipts are unchanged.

This is not evidence of a sustained production p95/SLA or general relevance/availability. Upstream timings and extra-hop behavior changed too; the whole 567 ms observed difference cannot be attributed to single-DOM parsing. In fact, the excluding-pacing p95 rose between samples. Its slowest query is q001, while the including-pacing p95 comes from q002; percentiles from different components must not be added or substituted. Two-DOM-to-one reduction is deterministically verified; the live run demonstrates a resultful under-five-second observation, not universal causality or a broad release qualification.

The five-second objective is recorded as the user's requested measurement target for this work. No new permanent release gate, hosted permission, paid cap or general service promise is introduced.

## Reproduce

```powershell
npm test -- src/__tests__/provider-single-dom.test.ts src/__tests__/provider-empty-responses.test.ts src/__tests__/provider-challenge-cooldown.test.ts src/__tests__/search-utils.test.ts src/__tests__/bing-request.test.ts
npm run build
$env:SEARCH_PROVIDERS = 'duckduckgo,marginalia,bing'
npm run benchmark:providers -- --live --max-requests 12 --concurrency 1 --limit 3 --repeats 1 --delay 1500 --mode fallback --json new-single-dom-fallback.json evals/providers/baseline-v1.jsonl
```

The tests are offline and the live command remains explicit/outside CI. Existing security and provider-policy limits remain in [README.md](README.md). A new run may differ; the exact receipt above is the observation being assessed.
