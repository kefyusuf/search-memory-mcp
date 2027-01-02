# Provider reliability and request-cost baseline

[Controlled MCP fallback under DNS pressure (#358)](fallback-pressure.md) compared merged #357 with the new recovery path. Across two rounds, 16/32 versus 22/32 connected calls returned results below five seconds. Paired validation timeouts fell from eight to two. Simulated DNS checks rose from 66 to 82, and slow probes increased p95 from 6,522 to 7,414 ms. A separate same-session repeat recovered in 4,264 ms. These measurements used synthetic DNS and HTTP.

[Live MCP wait pacing (#356)](marginalia-pacing.md) compared the pre-pacing build with merged #355 in four paired windows. Both used 105 transport admissions. Resultful calls under five seconds went from 62/64 to 58/64, with all misses and overruns in a window without pacing. Bing ran on 63 versus 62 searches. The only switch to Marginalia came before pacing activated. On the nine active calls, admissions went from 14 to 15 and both builds used Bing nine times.

[Marginalia misses and recovery (#354)](marginalia-recovery.md) recorded 32/32 resultful calls below five seconds across two candidate builds and 31/32 on the control. Bing ran on 31/32 calls in both groups. The follow-up for repeated one-second wait handoffs reduced simulated requests from 16 to 12–15 per eight searches. Bing calls fell from eight to six when continuations returned hits. This last change was verified offline.

[Four paired live MCP windows (#352)](mcp-window.md) compared #349 with #351 across 16 queries. Bing executions fell from 64/64 to 50/64, with no reduction in the evening window. Both builds returned results below five seconds on 64/64 connected SDK calls. P95 rose from 663 to 1879 ms and total network admissions from 72 to 97. Including measured session setup, 5/8 first answers arrived within five seconds.

[Marginalia priority during DDG cooldown (#350)](cooldown-priority.md) returned results below five seconds on 6/6 final live MCP calls, with a maximum of 1560 ms. Marginalia won one of three opportunities after a short wait. Bing answered the other five searches. Earlier paced panels measured 50/50 hits below five seconds with 49 Bing wins. The samples do not establish a sustained change in source share.

[Paired live Bing budget measurements (#347)](bing-window.md) compared #344 and #346 in four time windows. Both builds returned results within five seconds on 40/40 default searches. Bing supplied every item. The adaptive timeout appeared only in the separate Marginalia checks. See [controlled DNS recovery](adaptive-bing.md) for the slow-response tradeoff.

Latest repeated retry observation: [#308 three time-separated windows](retry-windows-v1.md). **89/90 resultful, 82/90 (91.1%) resultful below five seconds**, p95 **7139 ms**, max **11210 ms**; q002 **7/9** below the threshold. Retry starts **3**, Bing provider recoveries **2**, selected retry Bing wins **2**, downstream recoveries **0**. Only one of the three retry-bearing searches was resultful below five seconds; all three were q005/repetition two. All adverse/source/state/phase outcomes are retained; natural zero exposure remains explicit and no sustained/global-causal or relevance-equivalence claim is made.

Latest exhaustion guard: [#306 one bounded clean-empty Bing retry](exhaustion-v1.md). Structurally clean empties may retry the identical request once after 250 ms within the original shared 15-second budget; blocked/unknown/error/Retry-After responses do not retry. SDK/RPC `emptyRetries` metadata keeps extra starts/hops observable. Controlled exhaustion recovers a result at 3,250 ms versus a 3,000-ms resultless baseline. One retained panel: **30/30 resultful below five seconds**, p95 **3502 ms**, max **3514 ms**, but **zero live retries** occurred. Healthier upstream/state, not demonstrated live retry recovery, explains the current exposure; earlier adverse evidence remains unchanged.

Latest first-use increment: [#304 validated long-wait handoff](long-wait-v1.md). Eligible fallback waits >=1,000 ms can yield to configured healthy Bing while preserving one-shot, not-before and owned-budget recovery. Fixed-pacing q002 control: **4,550 → 3,450 ms**. One retained panel: **27/30 resultful, 27/30 below five seconds**, p95 **3388 ms**, max **3530 ms**; q002 **3/3** below the threshold. Source preference, query-cache/repetition/request-cost tradeoffs and slow-Bing risks are explicit; real-result equivalence and sustained/causal gains are not claimed. Three resultless runs and Marginalia challenge/cooldown prevent a broader resultful-reliability claim.

Latest repeated DNS observation: [#302 three time-separated windows](validation-windows-v1.md). **90/90 resultful, 90/90 (100.0%) resultful below five seconds**, p95 **4463 ms**, maximum **4653 ms**; q002 **9/9** below five seconds. All source/state/phase/adverse outcomes and prior cohorts remain visible. Near-zero validation without DNS is compatible with reuse, not an exact hit counter; unpaired same-morning observations do not establish causal savings or sustained SLO.

Latest transport increment: [#300 bounded provider prevalidation reuse](validation-reuse-v1.md). Provider HTML requests reuse positive origin prechecks for at most ten seconds while every new socket retains guarded lookup. A delayed-DNS Marginalia continuation completes in 1,900 ms under the unchanged 2,500-ms budget. One retained panel: **30/30 resultful, 30/30 below five seconds**, p95 **4476 ms**, maximum **4625 ms**; q002 **3/3** below the threshold. All adverse outcomes and security/state limits remain explicit; this unpaired snapshot does not establish causal improvement or sustained SLO.

Latest repeated handoff observation: [#298 three time-separated windows](handoff-windows-v1.md). **84/90 resultful, 69/90 (76.7%) resultful below five seconds**, p95 **9754 ms**, maximum **14742 ms**. q002 was **8/9** below the threshold. Handoff fired 4 times; 0 continuation records were observed. All adverse paths and source/state shifts are retained. Clustered same-morning observations do not establish sustained SLO or causal improvement.

Latest wait-path increment: [#296 bounded Marginalia wait handoff](wait-handoff-v1.md). Tight validated waits can yield to eligible configured Bing and resume once if needed, with honest deferred/cache/health accounting. Controlled fixed-pacing cases improve **5,550/5,750 → 3,450 ms**, preserving results. One retained live panel was **30/30 resultful below five seconds**, p95 **4,463 ms**, maximum **4,596 ms**; q002 took 4,596/1,696/2,961 ms. **The handoff did not fire live**, so the current timing/source mix is not causal evidence of its gain. Benchmark v3 adds deferred/continuation observations while retaining explicit v2 locales; old reports remain unchanged. Source/budget tradeoffs and native-client qualification limits are explicit.

Latest transport increment: [#294 guarded idle retention](idle-reuse-v1.md). A real TCP control demonstrates reuse across a 5,250-ms gap without changing provider preference/security checks. The one retained live panel was **29/30 resultful, 28/30 below five seconds**, p95 **4,842 ms**, maximum **5,768 ms**; it does not demonstrate better overall consistency. q002's Bing call was 247 ms with phases consistent with warm reuse, but Marginalia's 2,515-ms failure plus pacing kept total latency above five seconds. q006 was resultless once. All adverse evidence is retained; the original wait-path objective remains open.

Latest repeated new-order observation: [#292 latency and provider-source windows](source-windows-v1.md). Three fresh processes started over five minutes apart: **90/90 resultful, 89/90 (98.9%) below five seconds**, p95 **4,474 ms**, maximum **5,774 ms**. Each window used 20 Marginalia /10 Bing winning calls; all three initial DDG → Bing calls were below the threshold and later q001 calls resumed Marginalia. The prior-order sample had the same overall 89/90 rate; provider share shifted from 62/28 to 60/30, confined to q001. The remaining exceedance was ordinary q002 Marginalia-empty → Bing fallback. Same-evening source counts do not establish relevance equivalence, causal speedup or sustained SLO.

Latest targeted improvement: [#290 same-invocation DDG challenge recovery](challenge-recovery-v1.md). After a typed DDG challenge, eligible configured Bing is tried before a pending Marginalia; empty/error/filtered Bing still recovers through Marginalia. One unchanged panel was **30/30 resultful below five seconds**, p95 **4,489 ms**, maximum **4,836 ms**. The branch fired on the first call (2,145 ms), with an explicit first-success source-preference tradeoff; a paired fixture demonstrates the route effect, while live timing variation prevents full causal attribution or sustained-SLO claims.

Latest consistency observation: [#288 three time-separated live windows](time-windows-v1.md). Three fresh processes started over five minutes apart, each with the unchanged ten-query/three-repeat panel. **90/90 resultful, 89/90 (98.9%) strictly under five seconds**, pooled p95 **4,530 ms**, maximum **6,327 ms**, 163/300 HTTP. The sole exceedance was the first window's first query; first repetitions were 29/30 and later repetitions 60/60 below the threshold. Same-evening clustered samples, cache/backoff and upstream variation prevent sustained-SLO or causal claims; all raw receipts and adverse observations are retained.

Latest follow-up: [#286 response lifecycle and cooldown signals](cooldown-release-v1.md). One unchanged wide panel was **30/30 resultful below five seconds**, p95 **4,444 ms**, maximum **4,503 ms**. New cooldown paths did not fire live; faster upstream responses and six existing exact-empty hits prevent full causal attribution or a sustained-SLO claim.

Issue #260 extends `benchmark:providers`, the existing provider executor, attempt summary and health tracker. It does not change routing order or introduce telemetry. CI runs deterministic fixtures only; live provider runs remain explicit.

Latest phase follow-up: [#284 uncached fallback phases and parallel DNS](uncached-fallback-v1.md). Both DNS families remain checked concurrently; request-scoped numeric phases identify validation, headers, body and parsing. The wide panel was **30/30 resultful, 27/30 under five seconds, p95 8,110 ms**; its tail objective remains unmet. The separate [actual MCP run](../standalone/mcp-latency-v2.md) was **4/4 resultful under five seconds**, including one negative and one semantic cache hit. Upstream timing/cache differences prevent full causal attribution or a sustained-SLO claim.

Latest follow-up: [#282 exact empty-result reuse and actual MCP latency](empty-reuse-v1.md). Local reuse is regression-tested, but the one live panel produced **zero cache hits**, **29/30 resultful**, **24/30 under five seconds**, full p95 **7,322 ms**. The separate [actual Claude Code + DeepSeek calls](../standalone/mcp-latency-v1.md) took 13.5–27.6 seconds, with two results/two errors. These observations do not demonstrate a live speed improvement; all adverse outcomes remain published.

Latest latency follow-up: [#280 Marginalia deadline and deferred recovery](latency-budget-v1.md). The final unchanged ten-query/three-repeat panel returned **30/30** results, **28/30 (93.3%)** strictly under five seconds, full p95 **5,000 ms**, maximum **5,087 ms**. The strict p95 objective remains unmet. Both invocations are retained, including a failed first qualification that exposed uncancellable DNS prevalidation. The final live run did not reach the Marginalia deadline or DDG cooldown expiry; regression tests establish those behaviors, and upstream variation prevents full causal attribution.

Latest consistency evidence: [#278 wider repeated panel](wider-repeat-v1.md), ten queries × three repetitions in one bounded process. Results were 30/30, but only **20/30 (66.7%)** were strictly below five seconds including pacing; pooled p95 **7,787 ms**, maximum **9,638 ms**. The earlier three-query success is not generalized into a consistency/SLA claim; raw evidence, per-query/per-repeat rates and failures/skips remain visible.

The [#276 single-DOM snapshot](single-dom-v1.md) removes duplicate Bing/DDG DOM parsing while preserving structural validation. The first bounded run stayed resultful on 3/3 queries with **4,499 ms including-pacing p95**, under the user's five-second measurement objective. The report also retains the higher excluding-pacing percentile, changed HTTP-hop count and time-varying limitations; it does not claim a sustained SLA or assign the entire observed difference to the optimization.

The [#274 challenge-cooldown snapshot](challenge-cooldown-v1.md) immediately cools down structurally confirmed verification blocks using existing tracker timing and separates measured benchmark pacing from full run time. The observed fallback stayed resultful on 3/3 queries with one DDG challenge and two local backoff skips; full p95 was 5,066 ms, versus 2,049 ms excluding measured benchmark pacing. The including-pacing proposal remains unmet and historical evidence is unchanged.

Latest live evidence with corrected fixture language labels: [#272 locale-aware refresh](locale-live-v2.md). Bing and the existing default fallback each returned results for all three measured queries; q002's `tr-TR` resolution is explicitly recorded. The report retains DDG challenges and the unmet proposed latency target. Historical reports/receipts are unchanged; this snapshot does not establish an SLA or general regional/relevance qualification.

## Reproduce

Benchmark fixture language labels now use the [explicit #270 contract and version-2 locale metadata](locale-labels-v2.md): `en`, `tr`, `de`, `fr`, `es`, `it`, `pt`, `nl` plus their documented detector-label aliases. Explicit labels override heuristics; omitted labels retain heuristic resolution. Unsupported/empty labels fail before provider calls. Attempts/runs export the resolved language, market, Accept-Language and resolution source; the CLI prints an ID-only locale summary. Historical receipts remain unchanged and do not gain retrospective regional qualification.

Build first, then select the providers explicitly. The versioned public corpus `baseline-v1.jsonl` has three English/Turkish queries. Reports identify selected rows by ordinal IDs and the complete corpus SHA-256 rather than copying queries or local paths.

```powershell
npm run build
$env:SEARCH_PROVIDERS = 'duckduckgo,bing'
npm run benchmark:providers -- --live --max-requests 16 --concurrency 1 --limit 3 --repeats 2 --delay 1500 --mode isolated --json isolated-new.json evals/providers/baseline-v1.jsonl
npm run benchmark:providers -- --live --max-requests 16 --concurrency 1 --limit 3 --repeats 2 --delay 1500 --mode fallback --json fallback-new.json evals/providers/baseline-v1.jsonl
```

Each command has its own independent cap. `--live` and `--max-requests` are mandatory, at most 100 HTTP attempts per invocation; only concurrency one is supported. Delay is 1,000–60,000 ms between provider invocations. A single invocation can issue multiple HTTP hops; the request-scoped budget counts each actual transport hop, including failed network attempts and manual redirects, before dispatch. Hops retain existing provider redirect/socket policy. Overlapping HTTP dispatch is rejected in a benchmark scope; normal product execution is unchanged. Budget exhaustion is reported separately from upstream HTTP failures. A single health tracker retains backoff throughout the run.

`isolated` invokes each selected provider separately; `fallback` passes the same ordered providers through the existing fallback executor and stops at the first non-empty result. Neither mode includes result caches, embeddings, deep content fetching, planner-driven aggregate mode or relevance grading. `first-use` and `repeat-use` label process-local provider use, not independently cold OS/DNS/TLS state. Provider attempt latency excludes intentional pacing; run latency includes pacing and fallback waiting. Backoff rows are not network requests and their latency is zero; interpret provider percentiles alongside the backoff count.

The existing default query file remains supported. Older invocations must add explicit live/budget flags. `--dump` is intentionally unsupported: raw pages and arbitrary diagnostic strings can contain credential-bearing URLs or personal data. JSON and stdout contain only allowlisted metadata, counts, timestamps and categorical errors. Original query text, result URLs/text, request headers/bodies, environment values and local paths are not exported. Output files must be new; existing files are never overwritten. The CLI does not load `.env` files or send telemetry.

## Diagnosing HTML provider outcomes

The [issue #268 follow-up](bing-request-v1.md) isolated a Bing HTML request parameter that produced false-empty responses. The adapter now omits `mkt` while preserving the query and language header; the existing default fallback returned actual results on all three measured public queries. `--bing-controls --providers bing --max-requests 8` explicitly enables the bounded reverse-order parameter experiment; ordinary page diagnostics retain their four-request cap. These observations do not establish a stable availability or relevance SLA.

The [issue #266 investigation](empty-response-v1.md) reproduced a DuckDuckGo HTTP 202 challenge that had been counted as clean empty. DuckDuckGo/Bing now distinguish explicit no-result structure from active challenge forms and unknown empty markup. Use `node scripts/diagnose-provider-pages.mjs --live --max-requests 4 --json new-structure.json` after building for fixed-query metadata-only diagnostics; no raw HTML is saved and this explicit command is not a CI live probe. Historical baseline receipts retain their original interpretation and are not rewritten.

## Paid API boundary

Tavily, Exa and Webz require configured credentials. Brave becomes a paid/API path when `BRAVE_SEARCH_API_KEY` is configured; this implicit selection is covered by a regression. SearXNG requires its explicit base URL. Missing configuration or unknown/duplicate provider names fails before execution rather than falling back to a different provider.

Before any paid execution, the operator must obtain an approved spending cap and a conservative maximum charge per HTTP request for **every** selected API/feature tier, then explicitly supply `--spend-cap-usd` and `--paid-request-usd`. The entire HTTP budget multiplied by that maximum must fit the cap; the bound charges even failed and non-API hops conservatively. This is an operator-supplied cost ceiling, not independently verified pricing, a provider invoice or an account quota change. A stale/incorrect unit-price ceiling cannot guarantee a real bill. Do not run a paid benchmark without approved, validated pricing. No paid API was executed for this baseline. API-request cost for the selected keyless providers is USD 0; machine, bandwidth and maintenance costs are excluded, not claimed to be zero.

## Outcome definitions and proposed indicators

- `ok`: the first provider returned parsed results.
- `empty`: all invoked providers completed without a reported error but returned zero parsed results. This is distinct from an HTTP/network error. It is **not** independent proof of a semantically valid zero-result response: an unrecognized challenge or changed markup may also parse empty.
- `error` / `unavailable`: no result, with provider error or only cooldown skips respectively.
- `recovered-empty`: a later provider returned results after preceding parsed-empty attempts.
- `recovered-error`: a later provider returned results after an error or cooldown skip, possibly mixed with empty attempts.

Resultful SLI = resultful runs / total measured runs. Clean-completion SLI counts `ok`, `empty` and `recovered-empty` only; it must never be marketed as search usefulness or uptime. Report error exhaustion, recovery-after-empty and recovery-after-error separately. A resultful-run latency percentile excludes empty/error runs; always publish their counts to avoid survivor bias. Reports retain individual attempts and timestamps so both denominators can be reconstructed.

Initial internal SLO **proposals**, sourced from the measured snapshot and subject to owner review, are in [the baseline report](baseline-v1.md). They are neither adopted release gates nor customer SLAs. This follows the measurement/iteration approach in [Google SRE, Implementing SLOs](https://sre.google/workbook/implementing-slos/).

## Provider policy limits

The HTML adapters are best-effort integrations, not licensed API service guarantees. Current [DuckDuckGo terms](https://duckduckgo.com/terms) require authorized use and compliance with its acceptable-use policy; [Microsoft's services agreement](https://www.microsoft.com/en-us/servicesagreement) applies to its consumer services including Bing. These links document the review surface, not a determination that every automated/public/commercial use is authorized. Review current provider-specific terms and robots policy for the intended deployment; API and self-hosted providers have their own conditions and fees.

Respect existing cooldown, Retry-After, outbound policy and robots controls where applicable. Never rotate identities, solve challenges or bypass blocks to improve a benchmark score. A successful response or accessible URL is not permission, and parsed-empty/blocked samples are evidence to retain. No provider support or policy qualification beyond the measured setup is inferred here.

Latest time-separated validation-bound observations: [issue #312](validation-bound-windows-v1.md).

Recovered-provider availability and Bing prevalidation reuse: [issue #314](bing-recovery-v1.md).

Time-separated exact Bing reuse and recovery observations: [issue #316](reuse-recovery-windows-v1.md).

First-search challenge-cooldown headroom and retained source tradeoffs: [issue #318](challenge-headroom-v1.md).

Time-separated challenge-cooldown headroom and source observations: [issue #320](challenge-headroom-windows-v1.md).
