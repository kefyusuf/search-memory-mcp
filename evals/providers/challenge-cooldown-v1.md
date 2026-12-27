# Challenge cooldown and fallback latency attribution — issue #274

## Corrected behavior

Structurally recognized DuckDuckGo/Bing verification forms now throw `ProviderChallengeError`. The existing executor opens that provider's circuit after the **first confirmed challenge**, rather than treating it as an ordinary failure and waiting for the five-attempt window. During the existing initial cooldown, subsequent requests record `backoff` without dispatching the blocked provider and continue through the configured fallback order.

The default initial interval remains the health tracker's existing two minutes; existing configuration, half-open single-probe admission, bounded exponential failed-probe backoff/jitter and successful recovery remain in use. Late concurrent challenge responses count as failures but do not keep extending an already-open cooldown. Already dispatched work is not retroactively canceled. Cancellation releases a probe without penalizing provider health. Ordinary errors and genuine empty results retain their existing behavior.

This is process-local admission control, not persistent cross-process banning, access restoration or challenge bypass. The first challenge still costs one upstream call. Restarting the tracker resets its state. Provider order, request headers/endpoints, outbound security/body/redirect rules and live request limits are unchanged. Other untyped provider errors are not automatically classified as confirmed challenges.

## Timing fields and controlled verification

New fields are additive to version-2 baseline evidence:

- `runs[].durationMs`: existing full logical-run elapsed time, still including intentional benchmark pacing.
- `runs[].pacingMs`: measured time spent awaiting the benchmark's explicit pacing callback, including scheduler overrun.
- `runs[].durationMsExcludingPacing`: elapsed minus measured benchmark pacing; includes provider/network/parse work and provider-internal wait behavior. It is not a pure socket RTT or an actual unpaced production measurement.
- `sli.resultfulRunP95MsExcludingPacing`: nearest-rank p95 over resultful logical runs using the new component. The existing including-pacing field and historical meanings are unchanged.

A deterministic paired fixture uses identical fake provider costs (blocked 100 ms, healthy 200 ms) and 1,500 ms benchmark pacing. Ordinary-failure control consumes blocked work on all three queries; typed-challenge handling consumes it only on the first. Excluding-pacing times change from `[300,300,300]` to `[300,200,200]` ms; pacing from `[1500,3000,3000]` to `[1500,1500,1500]` ms. This isolates saved blocked work from saved benchmark waits; it is not advertised as measured provider latency. Additional regressions cover structural typing, first-challenge fallback, half-open exclusivity/recovery/caps, late observations, cancellation, ordinary errors and empty outcomes.

## Bounded live snapshot

The unchanged [three-query corpus](baseline-v1.jsonl) was run once through the existing default `duckduckgo,marginalia,bing` order on Windows/Node 24.22.0, 2026-12-27 09:10:30.841–09:10:40.794 UTC. Concurrency one, 1,500 ms pacing, one repetition, cap twelve HTTP requests; actual usage **six**, no budget rejection/network failure. Paid API-request cost was USD 0, excluding host/network costs. No model download, production/user database or hosted setting was involved. The shared workstation was also performing verification; timing is not an isolated-host performance experiment.

Exact sanitized receipt: [challenge-cooldown-v1-fallback.json](challenge-cooldown-v1-fallback.json). It retains actual per-attempt/run locale/header/source, corpus/code hashes, timestamps and cost/budget data. No raw page, query/result text, destination URL, token, authorization header or personal path is exported. No rerun was made to seek positive results.

The receipt's supplemental identities for provider base/challenge detection/health/executor modules were captured after execution from the unchanged build, explicitly marked separately from the CLI's in-run implementation fields. Neither those modules nor the executed benchmark code were edited or rebuilt between the run and that capture.

| Query        | DDG outcome          | Winner / parsed results          | Total ms | Measured pacing ms | Excluding pacing ms |
| ------------ | -------------------- | -------------------------------- | -------- | ------------------ | ------------------- |
| q001 / en-US | challenge error      | Marginalia / 10                  | 3,024    | 1,507              | 1,517               |
| q002 / tr-TR | backoff, no dispatch | Bing / 10 after Marginalia empty | 5,066    | 3,017              | 2,049               |
| q003 / en-US | backoff, no dispatch | Marginalia / 10                  | 1,862    | 1,505              | 357                 |

All three queries remained resultful. DDG has **one** observed challenge and **two** local backoff records, not three upstream failures. There are seven provider-attempt records but only five provider invocations; guarded HTTP hops account separately for six requests. The legacy stdout summary omits its backoff column, so use the JSON summary's `backoff` count when reconciling totals. DDG's zero p50 includes skipped admissions, not zero-latency upstream requests; its single measured challenge took 733 ms.

## Comparison and limitations

| Indicator                                             | Previous [locale-aware refresh](locale-live-v2.md) | This snapshot |
| ----------------------------------------------------- | -------------------------------------------------- | ------------- |
| Resultful logical runs                                | 3/3                                                | 3/3           |
| DDG challenge / backoff records                       | 3 / 0                                              | 1 / 2         |
| HTTP requests                                         | 9                                                  | 6             |
| Resultful-run p95 including benchmark pacing          | 6,772 ms                                           | 5,066 ms      |
| Resultful-run p95 excluding measured benchmark pacing | Not recorded                                       | 2,049 ms      |

Two blocked provider invocations were demonstrably avoided by admission control. The complete request-count/latency difference cannot be assigned solely to the change: upstream response time and extra-hop behavior also vary between runs, and the workstation was not isolated. The fake-clock paired test supplies causal verification for the local skip/pacing behavior; the live snapshot supplies bounded operational evidence.

The earlier unadopted 5,000 ms proposal was defined **including pacing** and is still missed by 66 ms in this snapshot. The new excluding-pacing figure is not substituted to declare that target met. Neither target nor hosted/release requirements changed. Three public queries do not qualify general relevance, availability, cold-start behavior, provider-internal causes or an uptime/latency SLA. DDG access remains challenged; healthier providers deliver the results.

## Reproduce explicitly

```powershell
npm test -- src/__tests__/provider-challenge-cooldown.test.ts src/__tests__/provider-baseline.test.ts src/__tests__/provider-health.test.ts src/__tests__/provider-empty-responses.test.ts
npm run build
$env:SEARCH_PROVIDERS = 'duckduckgo,marginalia,bing'
npm run benchmark:providers -- --live --max-requests 12 --concurrency 1 --limit 3 --repeats 1 --delay 1500 --mode fallback --json new-cooldown-fallback.json evals/providers/baseline-v1.jsonl
```

The tests are offline. The live command remains explicit, budgeted and outside CI; use a new output path. Existing policies and paid-provider approval/cap requirements remain in [README.md](README.md).
