# Time-separated fallback observations — issue #288

## Prespecified protocol

Source: the user's request after merging #287. Three fresh-process windows start at least **five minutes apart**, on the same workstation/network. Each uses the unchanged ten-query `wider-repeat-v1.jsonl` panel (five English, five Turkish queries), three repetitions, shared health/cache state inside its window, default DuckDuckGo/Marginalia/Bing order, concurrency one and **1,500 ms pacing per actual provider invocation**. State resets between windows; operating-system DNS/connection conditions are not controlled. First repetition means fresh application state, not a cold OS or guaranteed uncached upstream.

Each window has a **100 actual HTTP** cap, at most **300 total**, with no paid search/model calls. Only three planned invocations are permitted; failed, empty, capped and slow observations remain visible, with no favorable-outcome reruns. Do not run local tests or builds during a window. Wait for merge CI to finish before the first window; unrelated workstation and upstream activity remain uncontrolled. Record actual UTC starts and spacing rather than claiming exact scheduling.

The primary measure is resultful completion **strictly below 5,000 ms including pacing**. Exactly 5,000 ms fails. Report every window and pooled sample, nearest-rank p50/p95/max, resultfulness, repetitions, query IDs, first versus later repetitions, cache/backoff/HTTP counts and all slow observations with provider phases. Excluding-pacing timings are secondary and do not replace the primary denominator. Windows share time-dependent conditions; pooled requests are not independent SLA trials. No day/region coverage, sustained SLO, causal speedup or new release gate is inferred.

Implementation is frozen at merge commit `9d10724d554ec63c1382cf1d7694178c3271ccdf`; source/build/corpus hashes accompany the receipts. Existing adverse historical measurements remain unchanged. This increment changes evidence only, not product code or routing policy.
