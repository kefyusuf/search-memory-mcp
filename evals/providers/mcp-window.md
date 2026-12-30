# Paired MCP searches during DDG cooldown (#352)

[user] Measure the change in Bing dependence after [#351](cooldown-priority.md) and the consistency of resultful fallback below five seconds on a wider, repeated panel.

## Results on 2026-12-30

**Bing handled 50 of 64 searches after #351, down from 64 of 64 (−21.9 percentage points).** Both builds returned results in under five seconds on 64/64 calls. The reduction varied from eight searches to zero per 16-query window. The new route took longer at p95 and used 25 more network admissions. It did not improve the observed success rate, which was already 100% in the control.

| Measure                                         |     #349 control |              #351 |
| ----------------------------------------------- | ---------------: | ----------------: |
| Resultful searches                              |            64/64 |             64/64 |
| Resultful SDK calls below 5000 ms               |            64/64 |             64/64 |
| SDK p50 / p95 / maximum, ms                     | 174 / 663 / 1312 | 488 / 1879 / 2244 |
| Searches executing Bing                         |     64/64 (100%) |     50/64 (78.1%) |
| Bing wins among resultful searches              |     64/64 (100%) |     50/64 (78.1%) |
| Bing items among all returned items             |   320/320 (100%) |   250/312 (80.1%) |
| Bing transport admissions, including retries    |               68 |                51 |
| Bing empty retries                              |                4 |                 1 |
| Marginalia admissions / wins                    |            0 / 0 |           42 / 14 |
| DDG admissions / challenge responses / backoffs |       4 / 4 / 60 |        4 / 4 / 60 |
| All transport admissions                        |               72 |                97 |

All 64 matched pairs retained a result and met the strict threshold. Fourteen changed from Bing to Marginalia, none changed in the other direction and 50 kept Bing. The #351 call was faster in 14 pairs and slower in 50, including all 26 pairs where it granted priority. The slowest #351 call was q008 in window 1 (2244.214 ms, leaving 2755.786 ms). It included a Marginalia error followed by Bing recovery.

### Variation across the day

Each time links to the corresponding sanitized receipt. Times are UTC. Each cell with an arrow compares control → #351 regardless of run order. Every slot returned results under five seconds on **16/16** calls. P95 equals the maximum at this sample size.

| Window | Control start                  | #351 start                     | Bing executions | Priority wins / trials | SDK p50, ms | SDK p95 / max, ms | Admissions |
| ------ | ------------------------------ | ------------------------------ | --------------: | ---------------------: | ----------: | ----------------: | ---------: |
| 1      | [04:02:45](mcp-window-0.jsonl) | [04:06:26](mcp-window-1.jsonl) |         16 → 13 |                    3/8 |   169 → 695 |       1312 → 2244 |    20 → 25 |
| 2      | [08:07:54](mcp-window-3.jsonl) | [08:03:25](mcp-window-2.jsonl) |          16 → 8 |                    8/8 |   181 → 834 |        697 → 1970 |    17 → 22 |
| 3      | [12:07:55](mcp-window-5.jsonl) | [12:03:52](mcp-window-4.jsonl) |         16 → 13 |                    3/8 |   163 → 461 |        615 → 1608 |    17 → 29 |
| 4      | [16:04:20](mcp-window-6.jsonl) | [16:08:10](mcp-window-7.jsonl) |         16 → 16 |                    0/2 |   182 → 178 |        676 → 1566 |    18 → 21 |

- **Recovery.** Marginalia avoided Bing on 14/26 priority grants (53.8%). Bing answered all 12 remaining searches after seven empties, three errors and two wait handoffs. Neither deferred page resumed. Sixteen trials spent time waiting on the provider, ten of which won. Four of the other ten trials won.
- **Evening exception.** In window 4, Marginalia errored on q015 and q013. The next 12 searches recorded Marginalia backoff. Bing supplied all 16 responses. The sanitized phase data cannot distinguish a challenge, a rate limit or another upstream error. Omitting each window in turn gives reductions from 12.5 to 29.2 percentage points. These are sensitivity checks across four clusters.
- **Source coverage.** On English queries, Bing handled 24/32 searches after #351. Marginalia won 8/10 trials. On Turkish queries, Bing handled 26/32 and Marginalia won 6/16 trials. The same three Turkish queries won twice each (q004, q010 and q016). q010 returned one item instead of five on both wins, accounting for all eight missing items. The trial languages varied with the window. This panel cannot separate a language effect from provider availability or establish relevance.
- **Traffic.** Bing admissions fell by 17 (25%). Marginalia added 42, raising total admissions by 25 (34.7%). The study used 169/280 allowed admissions, with no denied dispatches, exhausted slots, search-cache hits or replacement calls. No paid provider was used. Provider-level errors remain visible even when the transport itself succeeded.

### Session startup and pacing

The strict measure starts immediately before `Client.callTool`. Each of the eight first calls encountered a DDG challenge, then received a Bing answer within 1312 ms. Between calls the client spent 78.10–78.43 seconds per slot on 15 pauses and local bookkeeping. Those gaps are outside the measured SDK calls. Provider-requested waits stay inside.

For a fresh session, the interval from opening the receipt to the first call ranged from **854 to 30660 ms**. Including this setup time, **5/8** first answers arrived within five seconds (3/4 control, 2/4 after). The three long starts were all first in their pairs. Window 2 took 30660 ms before #351's 834 ms q002 call, window 3 took 13583 ms before #351's 715 ms q015 call, and window 4 took 13315 ms before the control's 676 ms q016 call. This interval includes process launch, build verification and MCP initialization. It excludes earlier client imports. These timestamps cannot identify the slow step. The five-second result for a connected client should not be applied to fresh process launches.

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

For a fresh collection use a separate checkout of the [capture revision](https://github.com/kefyusuf/search-memory-mcp/commit/7e5ff227ccc98b903385e4a47e71b5f9c1ab6fd1) before the receipts were added. Install the locked dependencies and use the same Node release. The following PowerShell prepares both builds using the workspace TypeScript 7.1.2 compiler.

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
