# Marginalia misses and recovery during DDG cooldown (#354)

[user] Reduce unproductive Marginalia requests and dependence on Bing while keeping resultful fallback calls under five seconds. Each resultful call returns at least one item. Relevance is ungraded.

## Live observations

**The two candidates returned results under five seconds on 32/32 connected calls. The control did so on 31/32. Bing ran on 31/32 calls in each group.** The candidates used 50 admissions versus 51 in the control. Neither the two-miss predicate nor the recovery probe fired in these live sessions. The one-hop difference does not establish an improvement. The final change to repeated wait handoffs followed these captures and was tested offline.

Each row links to a sanitized 16-query session. P95 equals the maximum for these sample sizes. Hops count transport admissions for DuckDuckGo, Marginalia and Bing.

| Session (UTC)                                 | Revision | Hits / strict hits | SDK p50 / max, ms | Bing calls / wins | Bing items / all | Marginalia wins | Admissions (DDG / M / Bing) | Setup + first call, ms |
| --------------------------------------------- | -------- | -----------------: | ----------------: | ----------------: | ---------------: | --------------: | --------------------------: | ---------------------: |
| [12-30 19:52:12](marginalia-recovery-0.jsonl) | #353     |            15 / 15 |        169 / 1649 |           16 / 15 |          75 / 75 |               0 |             21 (1 / 3 / 17) |                   1824 |
| [12-30 19:55:51](marginalia-recovery-1.jsonl) | 8d907c6  |            16 / 16 |        224 / 2261 |           16 / 16 |          80 / 80 |               0 |             19 (1 / 2 / 16) |                   7581 |
| [12-31 04:03:23](marginalia-recovery-2.jsonl) | e4ec5ff  |            16 / 16 |        242 / 1565 |           15 / 15 |          75 / 80 |               1 |            31 (1 / 15 / 15) |                  12951 |
| [12-31 04:09:12](marginalia-recovery-3.jsonl) | #353     |            16 / 16 |        345 / 1741 |           15 / 15 |          75 / 80 |               1 |            30 (1 / 14 / 15) |                   1446 |

Session setup took 1161, 5320, 12291 and 842 ms in capture order. This includes launching the server, verifying the build and initializing MCP. Including that interval, only 2/4 first answers arrived in under five seconds. The four sessions used 101/140 allowed admissions with no rejections, paid services, exhausted slots or search-cache hits. No session was replaced.

### Evening comparison

Both sessions encountered a DDG challenge on the first call. The control saw two Marginalia errors and twelve backoffs. The candidate saw an error on its first trial and fourteen backoffs. These sessions did not classify the Marginalia errors.

The control returned zero items on q015 in 515 ms. DDG and Marginalia were in backoff and Bing stayed empty after its retry. The candidate got five Bing items on the first attempt. One fewer Bing retry and one fewer Marginalia hop explain the difference in admissions. The candidate was faster on three queries and slower on thirteen.

### Morning comparison

Both builds returned 16/16 results below five seconds, including five Marginalia items on q004. Bing answered the other fifteen queries. In both sessions, q002, q006 and q008 returned clean Marginalia empties. q004 interrupted the first streak and the pause after q008 outlasted the 30-second signal. No Marginalia challenge or rate limit was recorded. The candidate used one more transport admission overall and was faster in nine pairs and slower in seven.

**Why the follow-up changed.** After the pause, the control handed eight one-second waits to Bing. The candidate handed off seven and got one direct empty on q014. No continuation resumed. Both spent 16 admissions on those eight searches, with all answers coming from Bing. This motivated the final pacing change. The outcome of a never-requested continuation is unknown, so we exercise hits, empty pages and repeated challenges separately.

## Routing changes

[agent] Keep the [existing priority budget](cooldown-priority.md#routing). A trial requires 3000 ms remaining, allows 900–1800 ms for the first page and caps Marginalia at 2500 ms. A last available provider can still exceed five seconds.

- **Repeated misses.** Two distinct, clean priority misses within 30 seconds for the same market and Accept-Language yield the lead to healthy Bing. Marginalia remains available behind it. Another locale can use the priority slot. A live positive response clears the signal for that locale. A cached negative, cutoff, cancellation, transport error or filtered-out hit cannot add a miss.
- **Storage.** Reuse the 128-entry local cache of exact query digests with its original 120-second lifetime. Reads do not extend the timers. Clearing the cache invalidates in-flight writes. Shared hosted providers do not store the miss signal.
- **Failures.** An ordinary failure skips one extra ten-second interval in the originating DDG challenge. A failed priority attempt that opens the Marginalia circuit must wait through its cooldown and at least ten seconds. Preserve longer outstanding backoffs and track failures on resumed continuations.
- **Recovery.** Only a failed priority attempt can put half-open Marginalia ahead of healthy Bing. Require the configured opening sequence DuckDuckGo, Marginalia, Bing with DDG still in challenge cooldown or awaiting a probe. The provider admits one probe at a time. Cancellation and empty results release it. Success closes the circuit. An ordinary failed probe reopens it with exponential backoff and jitter.
- **Repeated waits.** While a DDG probe is pending after a challenge, two one-second Marginalia waits handed off to successful Bing answers within 30 seconds activate 30 seconds of pacing. An intervening Marginalia hit resets the count. Keep at least ten seconds between priority starts and retain the regular fallback if Bing cannot help. Recovery or a new DDG challenge ends that window. This never extends DDG backoff.

These choices can give Bing an unrelated query in the same locale, or add a second of waiting before a fast Bing answer. They do not add parallel requests, paid providers or retries.

## Controlled comparisons

The real MCP SDK and server used local HTTP fixtures with native clocks. Each comparison used a fresh server per build. The first two use the [panel fixture](marginalia-recovery-fixture.mjs). No external requests were made.

| Scenario                            | Control → candidate | Strict hits per build | Total simulated admissions | Bing calls | Maximum SDK ms |
| ----------------------------------- | ------------------- | --------------------: | -------------------------: | ---------: | -------------: |
| Misses then HTTP 429                | #353 → `8d907c6`    |                 16/16 |                    24 → 22 |    15 → 12 |    1024 → 1024 |
| Repeated challenge then recovery    | #353 → `e4ec5ff`    |                 16/16 |                    21 → 21 |     15 → 7 |    1026 → 1020 |
| Unclaimed waits, continuation hits  | #353 → `9e53e8f`    |                   8/8 |                    16 → 13 |      8 → 6 |     281 → 1238 |
| Unclaimed waits, continuation empty | #353 → `9e53e8f`    |                   8/8 |                    16 → 15 |      8 → 8 |     281 → 1385 |
| Unclaimed waits, repeated challenge | #353 → `9e53e8f`    |                   8/8 |                    16 → 12 |      8 → 8 |     281 → 1380 |

- **Misses.** A one-second wait preceded empty responses on q002, q006 and, in the control, q008. The candidate spent one request on q008 instead of three (3 vs 1019 ms). q007 used the next opportunity. A ten-second Retry-After occurred on q014 in the control and q009 in the candidate. q011 recovered after expiry on the candidate.
- **Challenge.** A second wait page on q006 opened the circuit. After the pause, q009 admitted a single probe. Its success restored the ordinary Marginalia-first order for the next seven calls. These fixtures assume direct hits after expiry.
- **Unclaimed waits.** A separate local stdio check started with q001 to trigger the DDG challenge, waited 125 seconds and measured q009–q016 only. Each Marginalia page requested one second. Simulated transport took 100 ms per Marginalia hop and 150 ms for Bing. The control never resumed, so its same eight calls serve all three outcomes. The [routing tests](../../src/__tests__/marginalia-recovery.test.ts) reproduce request counts using virtual timers. They also cover a slow probe cut off at 1800 ms followed by a 3000 ms Bing hit.

## Method and replay

[agent] All sessions use the same [16 public queries](mcp-window.mjs) and automatic locale detection. The product has no query IDs or language-specific rules for priority. Each pair compares a [merged control](https://github.com/kefyusuf/search-memory-mcp/commit/d419376d5f51964eb387c17eb42c0228f273c953) with a candidate on the same machine. The first pair puts historical misses close together. The second uses the original forward order, with the builds reversed.

- **Slots 0 and 1** used the control and [first candidate](https://github.com/kefyusuf/search-memory-mcp/commit/8d907c6ed8e6d5a74b12ddf5cc7768c3c0ceb086). Neither session lasted through the normal 120-second challenge cooldown.
- **Slots 2 and 3** used the [second candidate](https://github.com/kefyusuf/search-memory-mcp/commit/e4ec5ff964c43114766d1a594f03a7b8da564418) and the control. A concurrency regression test between pairs showed that a late failure could delay the first opportunity in a new DDG challenge. The second candidate binds the delay to the original opportunity. After eight queries, both processes pause 125 seconds to allow for recovery. The observer in these slots also distinguishes recorded Marginalia challenges and rate limits. The two pairs differ in timing, query order and revision. They are reported separately.

- Time the full MCP SDK 1.32.3 `Client.callTool` interval for `web_search` with `strategy: "fallback"` and `max_results: 5`. Include provider waits and all attempts. Exclude session startup and client pauses of 5200 ms between responses and the next request, using 125 seconds instead after q008 in slots 2 and 3. Use nearest-rank percentiles over every search. A fast empty is a failure.
- Use a fresh SQLite database with embedding and cross-lingual expansion disabled. Allow only DuckDuckGo, Marginalia and Bing. Keep all observations, including failures, with six transport admissions per search, 35 per process and 140 in total. Use at least two minutes between processes. The two pairs are short samples, with different exposure to cooldown.
- Count admissions to the guarded transport, including redirects, empty retries, continuations and any later validation failures. They are a request-cost proxy. No paid services. Store numeric timings, coarse statuses and counts without query text, result bodies, URLs, raw errors or credentials.
- Both builds can grant a priority trial while DDG is in challenge cooldown. The observer forwards the original decision without another call. `lowYield` indicates a positive miss predicate, which alone cannot show that the trial lease was free. `recovery` requires a due half-open peer and a live Marginalia attempt before Bing.

Replay the checked-in observations offline with Node 24.22.0.

```sh
npm test -- src/__tests__/marginalia-recovery.test.ts src/__tests__/cooldown-priority.test.ts
node --test evals/providers/mcp-window.test.mjs evals/providers/marginalia-recovery.test.mjs
node evals/providers/marginalia-recovery.mjs
```

For a fresh collection use the [second capture revision](https://github.com/kefyusuf/search-memory-mcp/commit/83f33148194a18da8852921435ad3ae182b6ea92) in a separate checkout. Use the project lockfile and TypeScript 7.1.2. Follow the [snapshot build steps](mcp-window.md#reproduction), substituting `.cache/354` for `.cache/352` and compiling three source snapshots. This capture revision can also read the first two sessions recorded with the [original runner](https://github.com/kefyusuf/search-memory-mcp/commit/c80452478f79d66c111307db7e0b72df172aad2a).

| Directory | Commit                                     | Slots |
| --------- | ------------------------------------------ | ----- |
| `before`  | `d419376d5f51964eb387c17eb42c0228f273c953` | 0, 3  |
| `after`   | `8d907c6ed8e6d5a74b12ddf5cc7768c3c0ceb086` | 1     |
| `target`  | `e4ec5ff964c43114766d1a594f03a7b8da564418` | 2     |

The [runner](mcp-window-run.mjs) verifies the compiler output and dependency lock. Use `node evals/providers/mcp-window-run.mjs --dry-run SLOT --recovery` with slots 0 to 3 for the controlled comparisons. Only explicit `--live SLOT --recovery` sends the public queries. Run live slots 0 to 3 in order. Receipts are exclusive and an incomplete run blocks the next slot.
