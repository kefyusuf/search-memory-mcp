# Empty-provider investigation v1 — issue #266

## Confirmed cause and correction

After #265 merged at `2f06e23`, a bounded metadata-only probe reproduced DuckDuckGo HTTP **202** responses with no result links, one `form#challenge-form` and two forms targeting `/anomaly.js`. HTTP 202 satisfies `Response.ok`; the old adapter parsed the challenge page into `[]`, and the executor recorded it as a clean empty search. This was a confirmed outcome-classification defect, not evidence that the result-link selector had changed.

The adapters now validate HTML outcome structure after parsing. DuckDuckGo challenge forms and explicit Bing CAPTCHA forms raise a fixed, credential-free error. Unrecognized zero-result markup raises a different error instead of silently counting as a valid empty result. Explicit provider empty regions retain their empty outcome. Normal results whose titles mention challenge/CAPTCHA, incidental script strings and dormant CAPTCHA placeholders remain valid. Generic HTML keywords alone are not a block detector.

The existing executor receives these errors, continues the same fallback order and records failures in its existing health tracker. Synthetic tests demonstrate error recovery and backoff after its existing failure threshold; no new cooldown duration or routing policy is introduced. The benchmark exports `challenge` and `unrecognized-response` categories instead of losing both in `provider-error`.

## Live evidence and limits

| Run                                       | Requests / cap | DuckDuckGo                                    | Bing                                                                                          |
| ----------------------------------------- | -------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Before-fix structure, 22:26:36–38 UTC     | 2 / 4          | HTTP 202, challenge form, zero parsed results | HTTP 200, explicit `.b_no` region, zero parsed results                                        |
| Additional Bing empty check, 22:27:21 UTC | 1 / 2          | Not requested                                 | Explicit “no results” and alternative-keyword signals inside `.b_no`; no active form detected |
| After-fix structure, 22:33:17–19 UTC      | 2 / 4          | HTTP 202, classified `challenge`              | HTTP 200, classified `empty`                                                                  |
| After-fix fallback, three public queries  | 6 / 8          | 3 errors, category `challenge`                | 3 explicit empty outcomes                                                                     |

Exact metadata receipts: [before](empty-response-v1-before.json), [additional Bing check](empty-response-v1-bing-empty.json), [after structure](empty-response-v1-after.json), [after fallback](empty-response-v1-fallback.json). Timestamps are UTC; execution was 2026-12-27 local time on Windows x64 / Node 24.22.0. All invocations used concurrency one and bounded provider HTTP hops. Before-fix exploration used fixed selector/phrase counts without saving pages; the committed after-fix diagnostic is reproducible and records implementation hashes. Later live runs are different responses, not byte-identical replay pairs. Failing-first synthetic regressions establish the classification change deterministically.

No raw page, challenge payload/token, query/result text, result URL, header, credential or personal path is published. Response SHA-256, size, status and fixed structural counters identify observations without exposing page content. No challenge was submitted, solved or bypassed; no browser/identity rotation, alternate provider endpoint or paid API was used. Generic challenge-related script assets in Bing are insufficient to claim an active challenge.

**The measured resultful rate remains 0/3.** Correct classification does not restore access to a challenged upstream. Bing returned an explicit no-result page even for these ordinary public queries; the page structure supports `empty`, but this does not prove semantic correctness or establish whether an upstream policy, filtering or other condition caused it. There was no live fallback recovery. No parser selector drift was demonstrated in these observations. Existing parser result fixtures still pass; no selector was changed speculatively.

The fix therefore repairs misleading clean-completion/error accounting and enables the existing cooldown behavior. It does not establish reliable provider availability, an uptime/quality SLA or automatic challenge recovery. Other providers still have their existing outcome handling. Unrecognized layouts/localized no-result messages may conservatively report an error until explicitly supported by evidence; no broad multi-language page guarantee is made.

## Reproduce safely

```powershell
npm run build
node scripts/diagnose-provider-pages.mjs --live --max-requests 4 --json new-provider-structure.json
$env:SEARCH_PROVIDERS = 'duckduckgo,bing'
npm run benchmark:providers -- --live --max-requests 8 --concurrency 1 --limit 3 --repeats 1 --delay 1500 --mode fallback --json new-provider-fallback.json evals/providers/baseline-v1.jsonl
```

The diagnostic permits only DuckDuckGo/Bing and at most four requests per invocation, uses the first fixed public baseline query, refuses existing output files and never stores HTML. It does not run in CI. Existing deterministic qualification checks test refusal, bounded settings and redaction; provider tests cover status-independent challenges, ordinary/unknown empties, result false positives, categorical export, fallback and cooldown. Existing outbound validation, body limits, redirect rules and benchmark budgets remain in force.

If the same upstream limitations persist, investigate each provider's permitted integration and availability before selecting another implementation. Retain these observations rather than retrying to obtain a positive sample or changing routing based on a tiny snapshot. Provider terms, policy limitations and the original measured SLO proposals remain in [README.md](README.md) and [baseline-v1.md](baseline-v1.md).
