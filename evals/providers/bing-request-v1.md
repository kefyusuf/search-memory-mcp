# Bing request correction and actual provider results — issue #268

## Confirmed client-side trigger

The earlier Bing adapter appended `mkt=<locale.market>` to the HTML `/search` endpoint. Counterbalanced tests of the same public query, unchanged user agent/headers and the same guarded transport isolated this parameter from query encoding:

| Control                               | First exploratory run         | Committed-tool repeat         |
| ------------------------------------- | ----------------------------- | ----------------------------- |
| `mkt=en-US`, `%20` or form `+` spaces | 0/4 resultful responses       | 1/4 resultful responses       |
| No `mkt`, `%20` or form `+` spaces    | 4/4 resultful, 9 results each | 4/4 resultful, 9 results each |

Each run made exactly eight requests, single concurrency, with 1,500 ms pacing. Four variants were followed by their reverse order. All query input values matched the original query. Empty responses had zero organic blocks and an explicit no-result region; positive responses had parsed organic results. The second run's one positive market-qualified response is retained: this is an observed integration trigger with upstream variability, not proof that `mkt` always fails or knowledge of Bing's internal cause. Space encoding alone did not explain the difference.

The fix removes `mkt` from the HTML request. Query text/encoding, endpoint, user agent, `Accept-Language`, timeout, cancellation and guarded transport are unchanged. English/Turkish regressions verify exact query and language-header preservation. No cookies, account/identity rotation, challenge submission, alternate endpoint, paid API or production routing change was introduced. This report does not characterize undocumented HTML behavior as an official API contract.

Receipts: [initial parameter experiment](bing-request-v1-initial-controls.json), [committed-tool repeat](bing-request-v1-controls.json). The latter includes implementation hashes, structural counts, exact timestamps, query identity, source and URL-shape checks. Initial exploration ran against main after #267 (`909c797`) using a metadata-only temporary probe; its receipt does not claim a committed probe implementation identity. Later observations are distinct network responses, not byte-identical replay pairs.

## Actual provider and product outcomes

| Measurement                                                                | Outcome                                                                                                            | HTTP budget |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------- |
| Before-fix Bing, four broad controls including English/Turkish             | 1/4 resultful; only the weather control produced results                                                           | 4/6         |
| Existing keyless Brave / Yahoo / Marginalia, first two baseline queries    | Brave 0/2 (HTTP 429); Yahoo 0/2 (network/HTTP 500); Marginalia 1/2, 10 results                                     | 8/10        |
| After-fix Bing, three unchanged versioned baseline queries                 | 2/3 resultful: 9 and 10 results; PostgreSQL query remained explicitly empty                                        | 3/4         |
| Existing default fallback `duckduckgo,marginalia,bing`, same three queries | **3/3 resultful**, 10 results per query; Marginalia answered q001/q003, Bing recovered q002 after Marginalia empty | 10/12       |
| Actual `web_search` tool handler, fresh owned database, baseline q001      | **5 structured Marginalia results**, all HTTP(S), unique URLs and nonempty titles checked in memory                | 3/6         |

Receipts: [four controls](bing-request-v1-before.json), [other keyless providers](bing-request-v1-other-providers.json), [Bing after](bing-request-v1-after.json), [default fallback](bing-request-v1-fallback.json), [actual tool](bing-request-v1-tool.json). The four-control corpus is [bing-controls-v1.jsonl](bing-controls-v1.jsonl); provider/fallback/tool steps reuse [baseline-v1.jsonl](baseline-v1.jsonl). Corpus SHA-256 values identify exact inputs. Execution was Windows x64, Node 24.22.0, 2026-12-27 local / 2026-12-26 UTC.

The initial four-control input was written with CRLF line endings. Its receipt retains the original raw-input SHA-256 and additionally records `canonicalLfSha256` for the committed LF-normalized corpus. Query rows/order/values are unchanged; this makes the byte-level distinction explicit rather than claiming identical file hashes across line-ending normalization. The other corpus receipts use the unchanged committed baseline bytes.

The product's default provider order already includes Marginalia. The earlier two-provider DDG/Bing diagnostic was **not** a measurement of that entire default order. Restoring Bing requests and exercising the existing fallback produced real results without a speculative order change. DDG still challenged all three baseline attempts; the existing classification and cooldown were retained. After the Brave rate-limit observations no additional Brave requests were made.

The actual tool receipt exercises `WebSearchServer.callTool` with a local request context, `strategy=fallback`, `deep=false`, `expand_query=false` and five-result limit. It uses a new task-owned SQLite database and cache-only model configuration with downloads disabled. It verifies the actual structured payload in memory; no native client, stdio transport, deep-fetch or separate model-quality qualification is claimed by this step. No production/user database is touched. Sources and URL/title validity were checked without publishing text or destination URLs.

## Limits and proposal status

Three successful fallback queries are a useful regression check, not a general relevance score, a stable availability estimate or a service guarantee. Bing still returned an explicit empty page for one standalone query. Its market-qualified controls varied, and the exact server-side mechanism remains unknown. Results can contain irrelevant content; title/URL validation is not a relevance judgment.

The current benchmark passes fixture locale labels through the existing detector-label resolver; two-letter fixture labels are not a full regional-locale override. These live cases therefore qualify the public query corpus and existing resolution path, not comprehensive locale selection. Exact `en-US`/`tr-TR` language-header preservation is verified separately by the adapter regressions. Broader explicit fixture-locale handling is a separate measurement follow-up, not evidence used to explain the English-query parameter control.

Fallback's recorded p95 logical-run latency was 6,374 ms including intentional benchmark pacing. The earlier **proposed**, unadopted 5,000 ms target is not met in this sample; it is not silently converted into a passing gate. No SLO/hosted release requirement was changed. Paid API-request cost was USD 0; machine/network/model-resource costs are outside that figure. Existing provider-policy limitations remain in [README.md](README.md).

## Reproduce with explicit caps

```powershell
npm run build
node scripts/diagnose-provider-pages.mjs --live --max-requests 8 --providers bing --bing-controls --json new-bing-controls.json
$env:SEARCH_PROVIDERS = 'bing'
npm run benchmark:providers -- --live --max-requests 4 --concurrency 1 --limit 3 --repeats 1 --delay 1500 --mode isolated --json new-bing-results.json evals/providers/baseline-v1.jsonl
$env:SEARCH_PROVIDERS = 'duckduckgo,marginalia,bing'
npm run benchmark:providers -- --live --max-requests 12 --concurrency 1 --limit 3 --repeats 1 --delay 1500 --mode fallback --json new-default-fallback.json evals/providers/baseline-v1.jsonl
```

Each command has an independent budget. Default page diagnostics still cap at four; only explicit `--bing-controls --providers bing` permits exactly eight for the four-variant reverse-order experiment. It uses one fixed public query, no account credentials and unchanged identity/headers. The control is diagnostic reproduction of the old parameter, never an automatic product retry or a challenge bypass. Existing output files are refused. Raw pages, query/result text, headers/tokens and personal paths are not exported. Live commands are not added to CI.

For an in-process tool reproduction, use a **new disposable** `CACHE_DB_PATH`, an already-qualified `HF_HOME`, explicit default provider order, disabled crosslingual/reranker configuration, and preload `scripts/qualification-cache.mjs` to disable model downloads. Instantiate `WebSearchServer`, call `web_search` through `createLocalRequestContext` inside `withProviderRequestBudget(6, ...)`, verify `structuredContent.results` and close the server in `finally`. The exact tool inputs and checked output invariants are recorded above; this step is distinct from the deterministic CI smoke and previous native-client qualification.
