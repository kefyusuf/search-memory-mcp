# First-search headroom during confirmed DDG challenge cooldown — issue #318

[user] After merging #317, increase q002's first-search 298-ms margin while improving resultful fallback consistency below five seconds.

## Mechanism and tradeoffs

The retained q002 worst first repetition was 4,702 ms: 3,018-ms benchmark pacing, 1,181-ms Marginalia invocation and 503-ms Bing invocation. Existing healthy-Bing preference after a confirmed DDG challenge applied only to the challenged invocation. The following request started Marginalia again even while DDG was still cooling down from that confirmed block.

Track that cooldown's internal provenance and carry the existing preference across requests only while a configured DDG provider remains in an unexpired confirmed-challenge cooldown. Eligible closed healthy Bing can run before noncached, non-probing Marginalia. Marginalia remains available after empty/error/filtered Bing outcomes. Generic failure, Retry-After-only and expired/half-open DDG states do not gain this new priority; caller source arrays, unrelated-source order, open/probe admission, empty-cache reporting and aggregate mode retain their behavior.

No upstream wait, cooldown, rate limit, cache horizon, provider deadline, retry limit or socket/address safety check is bypassed. A real Marginalia continuation still honors its full upstream wait when needed. Historical synthetic Marginalia-wait/Bing-retry fixtures explicitly disable only the new cross-request routing preference to keep exercising their original mechanism; separate active-policy integration covers fallback, waiting and cancellation.

[agent] This is a source-priority tradeoff, not a relevance or availability-equivalence claim: healthy Bing will more often supply results that might previously have come from Marginalia. A slow/failing Bing that has not yet tripped its circuit can delay an otherwise fast Marginalia result. The unchanged Bing owned deadline and cold/slow-network risk remain. The change targets the measured healthy-peer q002 chain rather than establishing a global five-second guarantee.

## Prespecified live panel

[agent] Commit implementation/tests/protocol/analysis before execution. Finish local build/checks and freeze source/build/script/dependency/corpus identities. Exactly one fresh-process default DDG/Marginalia/Bing fallback panel, unchanged `wider-repeat-v1.jsonl`, ten alternating English/Turkish queries, three repetitions, concurrency one, 1,500-ms logical-start pacing, maximum 100 free admitted transport attempts. Admissions are not packet-level wire proof. No paid call, forced recovery, selected query, extra provider diagnosis or favorable replacement. Do not overlap manually launched builds/tests. Retain all errors, empty, slow, backoff and rejection outcomes.

Primary success is resultCount > 0 and durationMs strictly below 5,000 including pacing; exactly 5,000 and fast empty fail. Nearest-rank percentiles include all runs. Retain every query/repetition/source path, q002 first/later duration/headroom and pacing, phase/counter/health/cache/deferred/resumed/retry/timeout records, and network counts. Route signatures describe reported provider order, not an unexecuted source's result. Exact reuse/recovery counters retain their existing definitions.

Compare #316's three 30/30 strict windows separately, including their q002 first durations 4,424/3,576/4,702 ms and prior source mix. The paired fixture isolates this routing mechanism with identical provider durations and pacing; different-time live panels do not isolate causality. No relevance equivalence, independent-trial confidence, cold OS/network guarantee or sustained/cross-day SLO claim. Native MCP/model inference latency is not qualified by this provider-only executor.

## Observations

Pending the single prespecified panel. Broader reliability remains in #246.
