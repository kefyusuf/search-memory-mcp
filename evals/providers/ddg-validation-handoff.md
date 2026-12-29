# DDG validation timeout handoff (#339)

A DDG validation timeout normally fires at 1000 ms, before the 1500 ms slow-failure threshold. The fallback executor now uses the attempt-local validation timeout counter even when the benchmark hides the transport error. It tries healthy Bing before Marginalia in this case. The decision does not establish a challenge cooldown. DNS checks, per-socket guards, cancellation and transport budgets are unchanged.

## Controlled evidence

Run npm test -- provider-validation-timeout. Both DDG and Marginalia resolutions stall in the Bing-hit fixture. The original order attempted both before Bing. With a 1700 ms synthetic Bing hit the new order completes in 2700 ms with one stalled lookup instead of two. Adding 1500 ms of benchmark pacing yields 4200 ms. DNS and transport are mocked. The separate empty-Bing and absent-Bing cases return a Marginalia hit in 2700 and 1000 ms respectively. All four are resultful below five seconds.

A healthy circuit does not guarantee a result. Moving Bing first can delay a direct Marginalia hit and makes Bing eligible for the first-fetch cap from #338. A late Bing hit may be lost if recovery fails.

## Live SDK sample

Three fresh stdio processes, two cache misses each, six provider admissions maximum per RPC. The q005 timing harness ran with a local diagnostic observer for errors. The four-second inter-call pause is excluded. Each call returned five Bing results.

| Process | First RPC (ms) | q005 (ms) |
| ------- | -------------: | --------: |
| 1       |           2784 |       658 |
| 2       |           2378 |       379 |
| 3       |           1705 |       719 |

All six finished under five seconds. One DDG validation timed out at 1506 ms attempt duration with a 1507 ms maximum timer gap. The existing slow-failure rule also covered it. There was no live validation timeout below 1500 ms and no Marginalia attempt. This small sample cannot establish a causal improvement or a sustained success rate.
