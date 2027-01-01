# Live MCP comparison of Marginalia wait pacing (#356)

**Both builds used 105 transport admissions.** The control returned results in under five seconds on 62/64 searches (96.9%). [Merged #355](https://github.com/kefyusuf/search-memory-mcp/pull/355) did so on 58/64 (90.6%). All seven searches without results and all five-second overruns came from a single pair of sessions in which the new pacing rule never activated.

The merged build called Bing on one fewer search. That difference came from a recovery probe before pacing began. Across the nine matched queries where pacing was active on #355, admissions rose from 14 to 15 and both builds used Bing nine times. This sample provides no evidence that pacing reduced Bing dependence or improved the five-second success rate.

## Connected client results

Four pairs of 16 searches per build ran over 18 hours. A strict hit requires at least one item and an unrounded client duration strictly below 5,000 ms. Times in the tables are rounded to the nearest millisecond.

| Measure                                                   | Pre-pacing control |       Merged #355 |
| --------------------------------------------------------- | -----------------: | ----------------: |
| Searches with results                                     |              62/64 |             59/64 |
| Strict hits                                               |              62/64 |             58/64 |
| Searches taking at least 5 seconds, including empties     |                  1 |                 3 |
| SDK p50 / p95 / maximum, ms                               |  257 / 3143 / 5360 | 305 / 4530 / 6617 |
| Admissions per resultful search, including cost of misses |               1.69 |              1.78 |
| Admissions by DDG / Marginalia / Bing                     |        4 / 38 / 63 |       8 / 34 / 63 |
| Searches calling Bing                                     |              63/64 |             62/64 |
| Bing wins / all resultful searches                        |              61/62 |             57/59 |
| Bing items / all items                                    |            305/310 |           285/295 |
| Marginalia wins                                           |                  1 |                 2 |
| Unused one-second handoffs with Marginalia first          |                 15 |                 5 |

Four fewer Marginalia admissions were offset by four more DDG admissions. One Bing empty retry on #355 kept the Bing admission count unchanged. Across query-matched pairs, #355 gained one strict hit and lost five. It was faster on 26 queries and slower on 38.

### Sessions

Each timestamp links to a sanitized receipt. Each session has 16 calls, so its nearest-rank p95 equals its maximum. The final column shows the setup duration and then setup plus the first call.

| Pair | Start (UTC)                                      | Build   | Hits / strict hits | SDK p50 / max, ms | Bing calls / wins | Admissions (DDG / M / Bing) | Setup / first response including setup, ms |
| ---- | ------------------------------------------------ | ------- | -----------------: | ----------------: | ----------------: | --------------------------: | -----------------------------------------: |
| 1    | [2026-12-31 08:10:11](marginalia-pacing-0.jsonl) | Control |            16 / 16 |        304 / 1630 |           15 / 15 |            32 (1 / 16 / 15) |                                 895 / 1503 |
| 1    | [2026-12-31 08:15:50](marginalia-pacing-1.jsonl) | #355    |            16 / 16 |        467 / 1992 |           15 / 15 |            29 (1 / 13 / 15) |                                1046 / 1764 |
| 2    | [2026-12-31 14:10:26](marginalia-pacing-2.jsonl) | #355    |            16 / 16 |        305 / 1937 |           15 / 15 |            26 (1 / 10 / 15) |                              12212 / 13285 |
| 2    | [2026-12-31 14:16:16](marginalia-pacing-3.jsonl) | Control |            16 / 16 |        171 / 1828 |           16 / 16 |             21 (1 / 4 / 16) |                                 870 / 1780 |
| 3    | [2026-12-31 20:10:38](marginalia-pacing-4.jsonl) | #355    |            11 / 10 |        376 / 6617 |           16 / 11 |             29 (5 / 7 / 17) |                        12421 / 17835 empty |
| 3    | [2026-12-31 20:16:54](marginalia-pacing-5.jsonl) | Control |            14 / 14 |        434 / 5360 |           16 / 14 |            30 (1 / 13 / 16) |                                 851 / 1668 |
| 4    | [2027-01-01 02:10:21](marginalia-pacing-6.jsonl) | Control |            16 / 16 |        162 / 1564 |           16 / 16 |             22 (1 / 5 / 16) |                              12256 / 12888 |
| 4    | [2027-01-01 02:16:06](marginalia-pacing-7.jsonl) | #355    |            16 / 16 |        170 / 1577 |           16 / 16 |             21 (1 / 4 / 16) |                                 871 / 1471 |

Including setup, **5/8** first calls returned results under five seconds. The connected client alone did so on 7/8 first calls. Setup took 12.2–12.4 seconds on the first process of pairs 2–4, spanning both builds. These timings do not isolate the reason for slow startup.

The eight sessions consumed 210 of the 280 allowed admissions. No budget rejection, exhausted call, cache hit or replacement run occurred. The first eight queries per session used 53 → 58 admissions with 30 → 27 strict hits out of 32. The last eight used 52 → 47 admissions with 32 → 31 strict hits. The changes in total request count include periods when the pacing rule was inactive.

## When pacing ran

In pair 1, the second unused handoff on q010 started pacing for q011–q015. In pair 2, q012 started pacing for q013–q016. The triggering calls are excluded from the nine active calls. Pairs 3 and 4 had no activation.

| Path observed on #355         | Calls | Control → #355 admissions | Control → #355 SDK p50, ms | #355 outcome                                        |
| ----------------------------- | ----: | ------------------------: | -------------------------: | --------------------------------------------------- |
| Bing first                    |     4 |                     7 → 4 |                  263 → 172 | Four Bing hits                                      |
| Marginalia priority trial     |     3 |                     5 → 9 |                 244 → 1529 | Two empties and one challenge, then three Bing hits |
| Marginalia already in backoff |     2 |                     2 → 2 |                  169 → 154 | Two Bing hits                                       |
| All active calls              |     9 |                   14 → 15 |                  244 → 175 | Nine strict hits on both builds                     |

The three trials consumed four more admissions than their matched controls. In pair 1, q012 and q014 each waited about a second for an empty continuation. In pair 2, q014 hit a challenge and Marginalia was unavailable for q015 and q016. The maximum active-call duration rose from 304 to 1,709 ms. The single Bing-to-Marginalia switch was pair 2 q009. Both builds admitted the earlier recovery probe. Only #355 got a result from it.

## Where the five-second target failed

The [third merged session](marginalia-pacing-4.jsonl) recorded 13 transport failures on admitted requests. The [matched control](marginalia-pacing-5.jsonl) recorded five. A search can make several attempts, and a provider can return no results after a successful transfer.

- **Merged q001–q004** returned no items in 5,414, 5,415, 4,530 and 4,530 ms. All three providers reported errors on each call. DDG and Marginalia both hit URL validation timeouts on q001 and q002. Bing took 3,391 ms on q001 and 3,402 ms on q002. Marginalia also hit validation timeouts on q003 and q004.
- **Merged q007** returned no items in 1,246 ms. DDG was in backoff. Bing remained empty after its retry, then the resumed Marginalia wait ended in a challenge.
- **Merged q010** returned five Bing items in 6,617 ms with a single admission. Connection and response headers took 6,353 ms. URL validation was reused. The [executor](https://github.com/kefyusuf/search-memory-mcp/blob/7d9aea2dc6f8e4c7af4d1e8a07d96db5429fd940/src/search/executor.ts#L321-L350) only applies the shorter Bing budget with a ready backup. Otherwise [Bing retains its full allowance](https://github.com/kefyusuf/search-memory-mcp/blob/7d9aea2dc6f8e4c7af4d1e8a07d96db5429fd940/src/providers/bing.ts#L31-L61). A hard five-second cutoff would have lost this answer.
- **Control q003 and q005** returned no items in 5,360 and 4,119 ms. Both saw Bing and Marginalia errors while DDG was in backoff. On q003 Bing body reading took 2,208 ms and the following Marginalia attempt took 2,250 ms.

The next investigation should isolate simultaneous validation failures and the time to Bing response headers when there is no ready alternative. The observations do not identify a single underlying network cause.

### Controlled comparison

Before going live, the same SDK and builds ran against local HTTP fixtures with native clocks. Both returned 16/16 strict hits. Admissions fell from 29 to 26 and Bing calls fell from 12 to 10 when the fixture returned useful Marginalia continuations. No live paced trial returned a useful continuation. The fixture results are excluded from every live count above.

## Method

[user] Measure network requests, Bing dependence and the share of calls returning results strictly below five seconds at different times in a real MCP client.

[agent] The [#356 measurement plan](https://github.com/kefyusuf/search-memory-mcp/issues/356) compares the [immediate parent of the pacing change](https://github.com/kefyusuf/search-memory-mcp/commit/83f33148194a18da8852921435ad3ae182b6ea92) with [merged #355](https://github.com/kefyusuf/search-memory-mcp/commit/7d9aea2dc6f8e4c7af4d1e8a07d96db5429fd940). The builds use the same dependency lock and compiler. Only `src/providers/health.ts` and `src/search/executor.ts` differ in the product code. Both include the [earlier changes for clean misses and recovery](marginalia-recovery.md). Comparing to #353 would also measure those changes.

- Each window runs both builds serially on the same host, with at least two minutes between processes. The planned order is control first, merged first, merged first, control first. Leave about six hours between window starts, with a four-hour minimum. No replacement runs.
- Start a fresh MCP stdio server with a new SQLite database for each session. Keep embedding and cross-lingual expansion off. Use the real MCP SDK 1.32.3 client to call `web_search` with `strategy: "fallback"`, `max_results: 5` and automatic locale detection. The configured providers are DuckDuckGo, Marginalia and Bing. No model or paid service is involved.
- Run the same [16 public queries](mcp-window.mjs) in forward order. Wait 5,200 ms after each response except after q008, when the client waits 125 seconds to let the initial 120-second challenge interval expire. This offers a chance to observe the waiting behavior. It cannot force a challenge, handoff or trial.
- Time the entire connected `Client.callTool` interval using the monotonic clock, including provider waits, failures and retries. Exclude the pauses between client calls. Report startup separately from the session marker through the first call start, including child startup, build verification and MCP initialization. Percentiles use nearest ranks across all calls. A resultful call returns at least one item. An empty, error or call taking 5,000 ms or longer fails the strict measure.
- Count admissions to the guarded transport, including retries, redirects, continuations and admitted attempts that subsequently fail. This is a proxy for network work. Bytes and monetary cost were not measured. Allow six admissions per search, 35 per process and 280 overall, with concurrency one. Count Bing execution per search separately from transport hops, winning searches and delivered items.

### Identifying exposure

The [observer](marginalia-pacing.mjs) records the routing decision separately from the outcome. A one-second Marginalia wait at the front of the pending-probe order followed by a successful Bing response is an unused handoff. Two such handoffs in 30 seconds can start pacing. `armed` records that transition on the triggering call using the read-only clock predicate. `paced` records where the router saw pacing active. A paced trial additionally requires that the tracker granted the trial. The first queries during the original DDG challenge can use the existing priority route without using this new behavior.

Match each query by window and ID. Show the first and last eight calls separately. For the exposure subset select calls by the merged routing decision and match their control counterparts. Outcomes in this subset describe what happened when the decision fired. Selection depends on earlier provider responses. This is a small, sequential, single-host sample with correlated calls and changing upstream behavior. It cannot establish causality, a sustained service level or relevance equivalence.

## Reproduction

Replay the checked-in sessions offline with Node 24.22.0 from the repository root.

```sh
node --test evals/providers/marginalia-pacing.test.mjs evals/providers/mcp-window.test.mjs evals/providers/marginalia-recovery.test.mjs
node evals/providers/marginalia-pacing.mjs
```

For a new study use a separate checkout of the [pinned capture revision](https://github.com/kefyusuf/search-memory-mcp/commit/f071bf3226186f46ce5d3020735ae912dc742c9b) before the receipts were added. Fetch the history of PR #355 if the pre-pacing parent is absent. Use the lockfile, TypeScript 7.1.2 and the [snapshot build steps](mcp-window.md#reproduction). Substitute `.cache/356` for `.cache/352` and set the two revisions below.

| Directory | Revision                                   | Slots      |
| --------- | ------------------------------------------ | ---------- |
| `before`  | `83f33148194a18da8852921435ad3ae182b6ea92` | 0, 3, 5, 6 |
| `after`   | `7d9aea2dc6f8e4c7af4d1e8a07d96db5429fd940` | 1, 2, 4, 7 |

The [runner](mcp-window-run.mjs) verifies the lockfile and the emitted JavaScript digests. Use `node evals/providers/mcp-window-run.mjs --dry-run SLOT --pacing` for slots 0 and 1 to exercise the [local fixture](q005-fixture.mjs). Only `--live SLOT --pacing` sends the public queries. Use slots 0 through 7 in order. The runner creates each live receipt exclusively and validates prior sessions before continuing. Preserve partial receipts. The checked-in observations contain timings, coarse statuses and counts without raw search terms, response bodies, result URLs, error messages or credentials.
