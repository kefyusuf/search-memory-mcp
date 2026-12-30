# Paired MCP searches during DDG cooldown (#352)

[user] Measure the change in Bing dependence after [#351](cooldown-priority.md) and the consistency of resultful fallback below five seconds on a wider, repeated panel.

## Protocol

[agent] Compare the #349 control (`46ea0ae`) with the merged #351 build (`feba802`). Each pair uses the same 16 public queries in the same order. Start the next pair at least four hours after the start of the last pair. Leave at least two minutes from the end of one process to the start of the next. Keep every observation, including the first call, a fast empty, a failure, a budget denial or a slow success. Never replace a run.

| Window | Slots in order | Builds in order | Query order                      |
| ------ | -------------- | --------------- | -------------------------------- |
| 1      | 0, 1           | Before, after   | q001 through q016                |
| 2      | 2, 3           | After, before   | Forward, swapping adjacent pairs |
| 3      | 4, 5           | After, before   | Reverse, swapping adjacent pairs |
| 4      | 6, 7           | Before, after   | q016 through q001                |

The [pinned panel](mcp-window.mjs) extends the [ten-query panel](wider-repeat-v1.jsonl) with rows 30, 28, 41 and 39 of the [larger set](queries-p1-04-50.jsonl), [general row 9](queries.jsonl), then row 49 of the larger set. IDs are local to this study. Each language has one technical, news, research, commercial, shopping, local, navigational and general query. Swapping pairs gives both languages equal exposure to even positions and reversals change which queries run early. Language is a corpus label. Only the text is passed to normal locale detection.

### Measurement

- Use Node 24.22.0 and the real MCP SDK 1.32.3 `Client` over `StdioClientTransport`. Every slot starts a fresh server and temporary SQLite database. Keep normal circuit, validation, connection and cache state within each slot. Do not reset OS or upstream caches.
- Call `web_search` with `strategy: "fallback"` and `max_results: 5`. Use DuckDuckGo, Marginalia and Bing. Disable embedding warmup, embedding generation and cross-lingual expansion as in the six-call SDK check. No model, paid service or provider-specific probe.
- Time the full SDK call with a monotonic clock, including serialization, provider waits, fallback and response handling. Exclude startup, teardown and a 5200 ms pause after each response except the last. The benchmark adds no delay inside transport. The client receives small diagnostic metadata alongside the normal tool output.
- Make 128 serial tool calls at most. Use the built-in network budget with up to six admissions per search, 35 per slot, 280 overall. Each admitted transport dispatch counts, even when validation fails before sending HTTP. Redirects, retries and continuations spend the same budget. Count rejected dispatches separately.
- Observe the original trial lease and forward the release callback unchanged. A trial is an actual priority grant during a confirmed challenge cooldown. A Marginalia win without Bing on that path is an avoided execution. Track a subsequent Bing win separately. Keep deferred and resumed attempts distinct. See [routing conditions](cooldown-priority.md#routing).
- Save one exclusive JSONL file per slot with build and panel identities, UTC timestamps, timings, cache state, attempt summaries, trial flag, source, counts and transport accounting. Exclude result bodies, URLs, raw error strings and credentials. An interrupted receipt blocks later slots.

### Outcomes and interpretation

[agent] Count a strict success only when at least one result reaches the SDK in **less than 5000 ms**. The denominator is all scheduled calls in a completed panel. Latencies include resultless calls. Use nearest ranks for p50 and p95, so a 16-call window has the same p95 and maximum. Match calls by window and query ID and count changes in both directions.

Bing execution share counts searches that actually try Bing, excluding backoff, cached empties and resumed attempts. Multiple HTTP dispatches count once here. Winning share uses searches with results. Item share weights each returned result up to the five-item cap. Neither a fast miss nor a missing source establishes a successful reduction in dependence. This is a local, time-clustered sample. Provider state, network conditions and run order can change within each pair. Availability does not measure relevance or end-to-end model latency.

## Reproduction

Offline checks and replay of the recorded sessions require no provider access.

```sh
node --test evals/providers/mcp-window.test.mjs
node evals/providers/mcp-window.mjs
```

For a fresh collection use a separate checkout of the protocol revision before the receipts were added. Install the locked dependencies and use the same Node release. The following PowerShell prepares both builds using the workspace TypeScript 7.1.2 compiler.

```powershell
$ErrorActionPreference='Stop'
$revs=@{before='46ea0ae8986716ee8a26ffce82f5950be3a18eec';after='feba802cab7e0b3325d4412935bf9b87c293cbf9'}
foreach ($arm in 'before','after'){
  $dir=".cache/352/$arm"
  if (Test-Path -LiteralPath $dir) {throw "Existing $arm build"}
  New-Item -ItemType Directory -Path $dir -Force | Out-Null
  git archive --format=tar --output=".cache/352/$arm.tar" $revs[$arm] -- src package.json package-lock.json tsconfig.json
  if ($LASTEXITCODE -ne 0){exit 1}
  tar -xf ".cache/352/$arm.tar" -C $dir
  if ($LASTEXITCODE -ne 0){exit 1}
  if ((Get-FileHash $dir/package-lock.json).Hash -ne (Get-FileHash package-lock.json).Hash){throw 'Dependency lock mismatch'}
  .\node_modules\.bin\tsc.cmd -p "$dir/tsconfig.json" *> ".cache/352/$arm-build.log"
  if($LASTEXITCODE -ne 0){Get-Content ".cache/352/$arm-build.log" -Tail 8; exit 1}
  Write-Output "$arm $($revs[$arm]) $((Get-ChildItem -LiteralPath $dir/build -Recurse -Filter '*.js').Count) files"
}
```

The [runner](mcp-window-run.mjs) verifies the dependency lock and a digest of the relative paths and contents of all emitted JavaScript files. Run `node evals/providers/mcp-window-run.mjs --dry-run 0` and then slot 1 against the [local fixture](q005-fixture.mjs) to exercise stdio offline. The fixture always challenges on DDG, serves a one-second Marginalia wait before a hit, and returns a Bing hit. Exclude it from live statistics.

Only `node evals/providers/mcp-window-run.mjs --live SLOT` sends public queries. Run one approved slot at a time in the order above. The client checks preceding receipts and elapsed time before connecting. An existing receipt cannot be overwritten.
