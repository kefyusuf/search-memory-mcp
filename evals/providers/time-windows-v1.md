# Time-separated fallback observations — issue #288

## Prespecified protocol

Source: the user's request after merging #287. Three fresh-process windows start at least **five minutes apart**, on the same workstation/network. Each uses the unchanged ten-query `wider-repeat-v1.jsonl` panel (five English, five Turkish queries), three repetitions, shared health/cache state inside its window, default DuckDuckGo/Marginalia/Bing order, concurrency one and **1,500 ms pacing per actual provider invocation**. State resets between windows; operating-system DNS/connection conditions are not controlled. First repetition means fresh application state, not a cold OS or guaranteed uncached upstream.

Each window has a **100 actual HTTP** cap, at most **300 total**, with no paid search/model calls. Only three planned invocations are permitted; failed, empty, capped and slow observations remain visible, with no favorable-outcome reruns. Do not run local tests or builds during a window. Wait for merge CI to finish before the first window; unrelated workstation and upstream activity remain uncontrolled. Record actual UTC starts and spacing rather than claiming exact scheduling.

The primary measure is resultful completion **strictly below 5,000 ms including pacing**. Exactly 5,000 ms fails. Report every window and pooled sample, nearest-rank p50/p95/max, resultfulness, repetitions, query IDs, first versus later repetitions, cache/backoff/HTTP counts and all slow observations with provider phases. Excluding-pacing timings are secondary and do not replace the primary denominator. Windows share time-dependent conditions; pooled requests are not independent SLA trials. No day/region coverage, sustained SLO, causal speedup or new release gate is inferred.

Implementation is frozen at merge commit `9d10724d554ec63c1382cf1d7694178c3271ccdf`; source/build/corpus hashes accompany the receipts. Existing adverse historical measurements remain unchanged. This increment changes evidence only, not product code or routing policy.

## Observed results

The protocol was committed before execution at `5d519c9`. Build and main-merge CI/CodeQL/Docker workflows completed before window one. No build or test was launched locally during the three live windows. All three benchmark processes exited zero. Only the three prespecified invocations were executed, with no retries or outcome selection.

| Window                       | UTC start, 2026-12-27   | Resultful / total | Resultful below 5 s | Full p50 ms | Full p95 ms | Maximum ms | HTTP / cap  |
| ---------------------------- | ----------------------- | ----------------- | ------------------- | ----------: | ----------: | ---------: | ----------- |
| [1](time-windows-v1-w1.json) | 19:22:03.505            | 30/30             | 29/30 (96.7%)       |       2,812 |       4,632 |      6,327 | 53/100      |
| [2](time-windows-v1-w2.json) | 19:27:19.312            | 30/30             | 30/30 (100%)        |       3,060 |       4,505 |      4,692 | 57/100      |
| [3](time-windows-v1-w3.json) | 19:32:31.387            | 30/30             | 30/30 (100%)        |       2,779 |       4,469 |      4,732 | 53/100      |
| Pooled                       | Three clustered windows | **90/90**         | **89/90 (98.9%)**   |   **2,831** |   **4,530** |  **6,327** | **163/300** |

Actual start spacings were **315.807 and 312.075 seconds**. Window three finished at 19:33:53.396 UTC; the entire observation interval was about twelve minutes, not different days or hours. One launcher timestamp precheck misparsed a PowerShell-converted date before window three; its recorded raw UTC start was independently checked afterward and met the planned five-minute spacing. There was no premature invocation or replacement run.

The full including-pacing p95 was below five seconds in all three windows, but one request exceeded the threshold. Thus the evidence supports **98.9% observed completion below five seconds in these windows**, not universal sub-five-second behavior. Excluding-pacing pooled p95 was 1,841 ms and is secondary. The earlier [#286 single-window 30/30 result](cooldown-release-v1.md) and all older adverse observations remain unchanged and are not mixed into this prespecified denominator.

## Sole latency exceedance and state effects

Window one, q001/repetition one completed with ten results in **6,327 ms**, comprising **3,026 ms measured pacing** and **3,301 ms excluding pacing**. DDG challenged after 498 ms; Marginalia failed after 2,508 ms, including 2,001 ms of requested wait and two transport attempts; Bing returned results in 294 ms. Safe phases retain DNS/header/body timings in the raw receipt. This is an observed sequential failure/wait/pacing combination, not evidence that Bing was the bottleneck or that the generic Marginalia failure has a more specific proven cause.

Across windows, the first repetitions returned **29/30 below five seconds**, p95 **4,732 ms**, maximum **6,327 ms**. Later repetitions returned **60/60 below five seconds**, p95 **3,228 ms**, maximum **3,356 ms**. q001 was 8/9 below the threshold; every other query was 9/9. The complete per-query/per-repetition/window breakdown and every slow or resultless observation are in the [summary](time-windows-v1-summary.json).

DDG had three live challenges, zero positive results and 87 backoff records. Marginalia had 72 actual provider invocations: 62 positive, nine live empty and one error; another 18 records were exact-empty cache hits, six in each window. Bing's 28 actual invocations all returned results. There were **163 HTTP requests, one network failure, no budget rejections**, and peak HTTP concurrency one in each process. Provider invocations and HTTP hops differ; wait-page continuations/redirects can issue additional HTTP. Local backoff/empty reuse are separately counted, not reported as live successes.

No new typed Retry-After or repeated-Marginalia-challenge outcome was observed; Marginalia's sole failure is categorized `provider-error`. These observations measure current fallback behavior, not a causal demonstration of the #286 signal changes. Cache and health state, upstream variation and query ordering contribute to repeat performance. No semantic result cache, model inference or real MCP application latency is measured by this provider-only executor.

## Verification, reproduction and next interpretation

[Provenance](time-windows-v1-provenance.json) retains frozen source/build/corpus and final receipt hashes. Independent calculations checked every raw run, strict threshold, pooled/window/query/repetition counts, nearest-rank percentiles, observed failure and immutable implementation hashes. Runtime was Windows x64, Node 24.22.0. Formatting and whitespace checks apply to this evidence-only increment; product tests are not claimed as newly rerun locally. CI provides the branch checks.

To reproduce the summary from retained receipts, run `python evals/providers/time-windows-v1-analyze.py`. To perform a new live observation, build the frozen checkout first, use a **new output path** and the command below, repeating only under a newly recorded bounded protocol. The CLI refuses existing output files. Redacted receipts contain public query IDs, allowlisted phases, counts and hashes; raw query/result content, credentials and private paths are excluded.

```powershell
$env:SEARCH_PROVIDERS = 'duckduckgo,marginalia,bing'
node scripts/benchmark-providers.mjs --live --max-requests 100 --concurrency 1 --limit 10 --repeats 3 --delay 1500 --mode fallback --json new-window.json evals/providers/wider-repeat-v1.jsonl
```

Agent recommendation: preserve the existing primary denominator and focus any subsequent optimization on the first-use sequential DDG/Marginalia wait path, with explicit result-coverage tradeoffs. Broader day/hour/network sampling is needed before claiming sustained consistency; these three clustered same-evening windows do not justify an independent-trial confidence interval or SLO. No new routing policy, release gate or permanent scheduling rule is adopted.
