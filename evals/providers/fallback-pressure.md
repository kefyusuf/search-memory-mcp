# Fallback under DNS and connection pressure (#358)

[The live #357 window](marginalia-pacing.md#where-the-five-second-target-failed) had two searches with DDG and Marginalia validation timeouts in the same call. Their waits were sequential, with a slow Bing attempt between them. A separate Bing-only hit took 6,617 ms. The recorded 6,353 ms phase includes both connection and response headers. The trace cannot isolate TCP connection time.

## What changed

- After a DDG validation timeout, a cold Bing request can start one query-free Marginalia origin check if it is still awaiting headers two seconds into its first fetch. The origin must be eligible and outside the positive cache. Recent low-yield trials and exact cached misses suppress speculative work. HTTP stays serial. The foreground validation limit still applies to any remaining wait. An unused or cancelled check cannot populate the origin cache. The socket lookup and redirect policy are unchanged.
- When both peer validations time out in the same search, the next eligible fallback within ten seconds tries Bing, Marginalia, then DDG once. It keeps the original Bing allowance. Generic failures, active backoff, custom provider lists and aggregate search do not trigger this route.
- If DDG and a previously challenged Marginalia are both due for probes, a single caller can give Marginalia a 900 ms first-page trial before healthy Bing. An existing recovery keeps its previous allowance. Bing retains its final-source budget if the probe fails.

We discarded an early header cutoff. A pilot exceeded the target at 5,053 ms even though its virtual-clock counterpart took 4,950 ms. A revised cutoff then lost a valid Bing answer in `pairedEmpty` when the slower backup DNS check succeeded but the page had no results. The retained policy changes the order after observed failures and leaves a pending Bing response alone.

## Controlled SDK results

On 2 January 2027 we ran 16 fixed cases twice per build. Round A ran #357 then #358. Round B reversed the build order. Each case had its own process, cache and health tracker. During round B, Windows returned `EPERM` during temporary SQLite cleanup after #357's seventh response. The driver resumed with case eight. The first seven records were kept and no call was replaced. The driver now retries temporary-file cleanup after closing the client.

Success requires at least one returned item. The five-second target also requires the **unrounded** duration of the connected SDK `callTool` to be strictly below 5,000 ms. All misses and slow calls stay in the denominator and the nearest-rank latency distribution. Each build saw the same synthetic cases. Live incident frequency is unknown.

| Two rounds of isolated calls                    |                  #357 |                  #358 |
| ----------------------------------------------- | --------------------: | --------------------: |
| Resultful                                       |                 24/32 |                 30/32 |
| Resultful below 5 s                             |           16/32 (50%) |        22/32 (68.75%) |
| Resultful below 5 s including recorded setup    |                  3/32 |                  4/32 |
| p50 / p95 / maximum, ms                         | 4,447 / 6,522 / 6,530 | 4,453 / 7,414 / 7,457 |
| DDG and Marginalia both hit validation timeouts |                     8 |                     2 |
| All validation timeouts                         |                    32 |                    26 |
| Bing attempts / wins                            |               32 / 22 |               30 / 20 |
| Marginalia wins                                 |                     2 |                    10 |
| Transport admissions / failures                 |               66 / 42 |               70 / 40 |
| Simulated HTTP dispatches                       |                    34 |                    44 |
| DNS checks (A and AAAA pairs)                   |                    66 |                    82 |
| Backup DNS starts / joined                      |                 0 / 0 |               22 / 10 |

Both rounds kept every resultful and every on-time control call. In each round, `cold` and `overlap` turned misses into on-time Marginalia answers. `repeated` also recovered, but was late. In `ready` a due Marginalia probe answered before Bing ran. This avoided a roughly 6.5 s wait twice. Bing’s own connection time remains untested.

**Cost and remaining delays.** Twelve backup checks went unused. A join counts even when foreground validation subsequently times out. The checks carry no query. The HTTP count includes newly possible recovery attempts and failed probes. The peak admitted request count was one at a time, with no rejections. No call exceeded the four-admission cap. Setup took 1,018–1,648 ms for #357 and 1,047–4,078 ms for #358, measured separately from each call.

A 3,000 ms backup lookup in `stalled` still exhausted the foreground allowance. In `slowProbe`, the extra trial delayed the only useful answer by 957 and 892 ms, increasing p95. `boundedProbe` absorbed a similar cost but still finished within five seconds. With both peers cooling down, `sole` kept the late Bing hit in each round. The change improves the number of timely answers on this panel at the cost of extra DNS work and a slower tail.

### Individual calls

The JSONL files retain every observation from [#357 A](fallback-pressure-357-a.jsonl), [#358 A](fallback-pressure-358-a.jsonl), [#358 B](fallback-pressure-358-b.jsonl) and [#357 B](fallback-pressure-357-b.jsonl). Times below are rounded milliseconds. B marks a Bing hit and M marks a Marginalia hit. No DDG call returned an item. Profiles marked `prior` in the fixture seed one generic failure per provider. They do not supply a paired DNS signal. The `due` cases start after simulated DDG failures and a Marginalia challenge have reached their probe times. The `cooldown` case keeps both unavailable.

| Case           |     #357 A |     #358 A |     #357 B |     #358 B |
| -------------- | ---------: | ---------: | ---------: | ---------: |
| `cold`         | 5,436 miss |    4,644 M | 5,439 miss |    4,620 M |
| `repeated`     | 5,425 miss |    5,273 M | 5,423 miss |    5,236 M |
| `shortDns`     |    5,719 M |    5,284 M |    5,679 M |    5,259 M |
| `healthy`      |    1,286 B |    1,270 B |    1,253 B |    1,261 B |
| `late`         |    4,431 B |    4,438 B |    4,403 B |    4,420 B |
| `body`         |    4,364 B |    4,409 B |    4,368 B |    4,382 B |
| `denied`       |    4,436 B |    4,432 B |    4,433 B |    4,393 B |
| `stalled`      | 5,436 miss | 5,424 miss | 5,427 miss | 5,426 miss |
| `empty`        |    4,419 B |    4,453 B |    4,420 B |    4,387 B |
| `ready`        |    6,530 B |      236 M |    6,512 B |      263 M |
| `slowProbe`    |    6,500 B |    7,457 B |    6,522 B |    7,414 B |
| `sole`         |    6,518 B |    6,555 B |    6,517 B |    6,551 B |
| `pairedEmpty`  |    4,429 B |    4,418 B |    4,447 B |    4,414 B |
| `pairedBody`   |    4,382 B |    4,380 B |    4,366 B |    4,355 B |
| `overlap`      | 5,426 miss |    4,828 M | 5,428 miss |    4,810 M |
| `boundedProbe` |    3,787 B |    4,676 B |    3,756 B |    4,681 B |

### Consecutive calls in one session

We also ran three distinct queries on a fresh server for [#357](fallback-pressure-357-seq.jsonl) and [#358](fallback-pressure-358-seq.jsonl), with 5,200 ms gaps **outside** each timed call. This sequence starts without injected health history. It tests the routing signal that the isolated panel never activated.

| Case       |       #357 |       #358 |
| ---------- | ---------: | ---------: |
| `stalled`  | 5,424 miss | 5,413 miss |
| `repeated` | 5,406 miss |    4,264 M |
| `healthy`  |    1,203 B |    1,122 B |

Both builds missed the first search. In #358, the second call deferred DDG once, used the existing Bing allowance and joined the backup check. The third call started with DDG again. Admissions fell from eight to seven and simulated DNS checks from six to five. HTTP dispatches rose from three to four. Client setup took 924 ms for #357 and 1,154 ms for #358. A separate development run saw 13,529 ms of startup before the first candidate call. A connected-call target does not cover that delay. This three-call check is separate from the 32-call comparison.

The fixtures test recovery and budgets. They cannot measure real network latency, relevance or long-term source share. In a live comparison, count `fallbackDnsStarts` on Bing, `fallbackDnsUses` on Marginalia and `ddgDnsDeferrals` on the reordered Bing attempt. Compare them with wins, failures, actual request counts and the cost of failed probes.

## How to reproduce

Run the same [SDK driver](fallback-pressure-run.mjs) and [transport fixture](fallback-pressure-transport.mjs) against a trusted local build of each revision. The driver uses a real MCP SDK client over stdio and a disposable SQLite cache. It replaces DNS and Undici fetch, disables model work and checks that interception took effect. No live provider, paid API, model or network path is measured.

```sh
npm run build
node evals/providers/fallback-pressure-run.mjs ./build
node evals/providers/fallback-pressure-run.mjs ./build sequence
npm test -- src/__tests__/fallback-pressure.test.ts
```

For the control, keep this driver and pass the build directory compiled from [merged #357](https://github.com/kefyusuf/search-memory-mcp/commit/48eda9cf53a8227ea23b3a003499e397f3196ade). The candidate is [5fe5ed7](https://github.com/kefyusuf/search-memory-mcp/commit/5fe5ed7279cea0b28aefcea1e6ff1e142d71ee62). Captures used Node 24.22.0 on Windows. Virtual-time tests assert the routing boundaries separately from native wall-clock results.
