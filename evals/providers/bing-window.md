# Dynamic Bing budgets on the live fallback chain (#347)

**Both builds returned results on 40/40 searches below five seconds. Bing won every search in both arms.** The default chain selected neither adaptive path on #346. A separate check confirmed the shorter timeout after a real Marginalia hit. No live Bing call approached either limit. These windows cannot establish a reduction in result loss or Bing dependence.

## Primary results

| Revision |  Hits | Hits under 5 s | Median / p95 / max ms | Smallest margin ms | Bing executions / wins | Bing items / all items |
| -------- | ----: | -------------: | --------------------: | -----------------: | ---------------------: | ---------------------: |
| #344     | 40/40 |          40/40 |    1684 / 2131 / 2193 |               2807 |                40 / 40 |              400 / 400 |
| #346     | 40/40 |          40/40 |    1687 / 2112 / 2232 |               2768 |                40 / 40 |              391 / 391 |

Across 40 pairs there were no gained or lost hits, strict completions or changes of winning provider. #346 was faster in 22 pairs and slower in 18. Its p95 was 19 ms lower and its maximum was 39 ms higher. Both maxima occurred on q001. The two arms saw different live responses under identical first Bing timers, so these differences do not demonstrate a policy effect.

The nine-item drop was confined to **q010 in window 4**. Bing returned ten items on [#344](bing-window-6.json) and one on [#346](bing-window-7.json). Both calls used the normal 2000 ms limit and finished the Bing step in under 200 ms without a retry. The receipts cannot identify a relevance or content change. The only empty retry occurred on q005 in window 1 on #344. It recovered ten results in a 2131 ms search.

### Paired windows

All start times are UTC on 2026-12-29. Each linked receipt contains ten primary searches, all successful below five seconds. The first gap was 3 h 54 min, followed by two gaps of about 30 min. The sequence spans 4 h 57 min. Uneven spacing and a shared host limit inference about other networks or times of day.

| Window | #344 start                     | #346 start                     | #344 / #346 max ms | #344 / #346 max ms minus pacing | #344 / #346 primary admissions |
| ------ | ------------------------------ | ------------------------------ | -----------------: | ------------------------------: | -----------------------------: |
| 1      | [16:19:08](bing-window-0.json) | [16:21:40](bing-window-1.json) |        2138 / 2088 |                       630 / 581 |                        12 / 11 |
| 2      | [20:15:25](bing-window-3.json) | [20:12:54](bing-window-2.json) |        2102 / 2232 |                       601 / 730 |                        11 / 11 |
| 3      | [20:45:46](bing-window-5.json) | [20:43:10](bing-window-4.json) |        2095 / 2112 |                       585 / 607 |                        11 / 11 |
| 4      | [21:13:26](bing-window-6.json) | [21:16:02](bing-window-7.json) |        2193 / 2164 |                       690 / 663 |                        11 / 11 |

Measured pacing ranged from 1500 to 1515 ms per search. After subtracting it per row, median / p95 / maximum were **175 / 617 / 690 ms** on #344 and **179 / 607 / 730 ms** on #346. These are adjusted benchmark observations. No MCP client latency was measured.

### What selected Bing

In every process DuckDuckGo returned a challenge on the first search. The next nine skipped it during cooldown. That gave each build four challenges, 36 backoff skips and no validation timeouts. The executor preferred healthy Bing ahead of Marginalia. Bing always recovered, so there were **zero primary Marginalia attempts**. Every first Bing timer was 2000 ms. On #346 the counts were 40 normal, zero recent-success, zero DNS-pressure and zero last-source executions. The longest Bing step took 618 ms on #344 including the retry and 423 ms on #346.

The main panels used 89 network admissions. The separate checks used 18. Across both arms the total was **107 of 280 permitted**, with no budget rejections, no overlap and no paid requests.

## Separate live check

| Window | Marginalia query | #344 result and time | #346 result and time | q002 first Bing timer ms, #344 / #346 | q002 elapsed ms, #344 / #346 |
| ------ | ---------------- | -------------------- | -------------------- | ------------------------------------: | ---------------------------: |
| 1      | q005             | Error, 2503 ms       | 10 items, 1747 ms    |                              — / 2799 |                      — / 162 |
| 2      | q009             | Challenge, 1392 ms   | Error, 554 ms        |                                 — / — |                        — / — |
| 3      | q001             | Error, 2509 ms       | 10 items, 436 ms     |                              — / 2799 |                      — / 165 |
| 4      | q010             | 1 item, 2451 ms      | 1 item, 1402 ms      |                           3099 / 2799 |                    170 / 174 |

A dash means there was no qualifying hit, so no follow-up was sent. The two errors around 2500 ms included about 2000 ms of waiting. Their sanitized error classes do not isolate the cause. The probe ran before the Bing decision, so its success rate cannot be credited to the Bing budget.

**Window 4 was the only matched positive-history pair.** With a real Marginalia success on each tracker, #346 set the first Bing timer 300 ms lower. Both follow-ups returned ten Bing items. All four follow-ups reused a validated Bing origin and finished in 162–174 ms. The shorter timer was selected three times and never cut a response short. The probe demonstrates that the signal reaches Bing, but the sample contains no live timeout rescue or loss from the new limit.

[agent] Keep the current thresholds pending exposure to slow responses. To study lower Bing dependence, prioritize the DDG challenge and cooldown path that kept Marginalia out of all 80 default searches. Compare the availability cost of giving Marginalia a chance before changing the order. Use the [controlled DNS study](adaptive-bing.md) for the slow-response tradeoff. These live timings alone do not justify tightening the timer.

## Method

[user] Measure availability, dependence on Bing and completion below five seconds after [#346](adaptive-bing.md).

[agent] Protocol commit `3c53f83` fixes the revisions, inputs, order and limits before the first live call. The primary panel uses the same [ten public fixtures](wider-repeat-v1.jsonl) in each fresh Node process. Five use English and five use Turkish. The default order is DuckDuckGo, Marginalia and Bing. The executor can reorder or skip providers using its normal health, validation and cache rules. All searches share state within one panel. The two revisions use separate processes on the same host and may share OS DNS state.

| Revision | Source    | First Bing timeout when recovery is available                                         |
| -------- | --------- | ------------------------------------------------------------------------------------- |
| #344     | `460cb93` | Existing shared budget                                                                |
| #346     | `179b80a` | Same default, with overrides for recent Marginalia success and DDG validation timeout |

Four windows start at least 30 minutes apart. Each contains both builds, with #344 first in windows 1 and 4 and #346 first in windows 2 and 3. The gap from the end of one process to the start of the next is at least two minutes. Pair on window and query ID. Keep every response, including errors, cached empties, cooldown skips and failed retries. No resampling.

Each process permits 30 network admissions in the primary panel and up to five more in a separate diagnostic. These limits include failed prechecks and HTTP hops. The entire study allows at most 280 admissions, concurrency one, and zero paid requests. Production retry, transport validation and response parsing stay in place. The only observer wraps Bing in a serial benchmark process, forwards the original arguments and records the native timeout durations. Its first timer is the 15-second outer deadline, its second is the first fetch and a third indicates an empty retry. The hint and the timer are distinct. A floor can give different hints the same timer.

### Measures

- A hit requires at least one parsed result. Strict success requires a hit and total elapsed time below 5000 ms. Percentiles use nearest rank over all primary searches, including failures.
- The harness waits 1500 ms before each subsequent provider execution in the process. Total elapsed time includes those waits. The second timing view subtracts measured pacing from each search before recomputing percentiles. Pacing can consume the shared deadline, affect cache reuse and change which provider wins. Subtraction cannot reconstruct an unpaced execution or measure MCP client latency.
- Count Bing executions separately from searches won and returned items. A retry is another fetch within one execution. A cooldown skip is never an execution. Winning share uses resultful searches as its denominator. Item share uses all returned items. The benchmark measures parsed availability and does not judge relevance.

### Separate live diagnostic

Only when the primary panel has no Marginalia attempts, run one Marginalia-only query on a fresh tracker. Windows 1–4 use q005, q009, q001 and q010 respectively. A live non-empty response qualifies a second query, q002, with Bing first and Marginalia available on the same tracker. The 1500 ms separation before each diagnostic search lies outside its timer. A subsequent provider handoff within q002 includes the wait. The process can reuse a validated Bing origin from the primary panel. The diagnostic records the actual hint and timeout without manufacturing a hit, inducing DNS delays or resetting a failed probe. Its results are excluded from every primary rate.

## Offline verification

```sh
node --test evals/providers/bing-window.test.mjs evals/providers/dns-window-analysis.test.mjs evals/providers/observe-budget.test.mjs
node evals/providers/bing-window.mjs
```

The verifier reads the eight receipts in slot order and checks the schedule, identifiers, build fingerprints, request ceilings, timing arithmetic, provider totals, diagnostic eligibility and observed timers. It makes no provider calls.

For a separately authorized live repeat, use a clean checkout of `3c53f83` with its locked dependencies. Use Node 24.22.0 and TypeScript 7.1.2 as in this run. Compile the two source revisions with their own tsconfig and set `--outDir` to `.cache/347/before` and `.cache/347/after` under the protocol checkout. Copy the unchanged package.json to `.cache/347/package.json`. The fingerprint covers all 108 emitted JavaScript files in each build with normalized relative path separators. The only differing outputs were the provider benchmark, base, Bing, health and search executor modules.

Run `node evals/providers/bing-window-live.mjs --live SLOT` once per slot from 0 through 7, following the spacing above. A slot lock is created before sending requests. Existing reports cannot be overwritten. Saved observations use query identifiers, sanitized error classes and numeric metadata. They omit raw query text, pages and returned links.
