# Paired DNS handoff windows (#341)

## Method

Compare b2b4cac (#338) and fe6bf0a (#340) on the same ten public queries in wider-repeat-v1.jsonl. Each revision runs once per window in a fresh Node process. Window order is old/new, new/old, old/new. The processes run serially on one host and share external network conditions and possibly OS DNS state. Windows start at least 300 seconds apart.

Protocol commit 60da03f pins both compiled executor hashes, the corpus, order and traffic limits. The two TypeScript builds differed only in search/executor.js. Each process permits at most 50 free provider admissions with concurrency one, 1500 ms pacing, the default DDG/Marginalia/Bing fallback order and no replacement calls. Retain all errors, empty responses and backoff outcomes. The limit applies to admissions, including failed prechecks. It does not count DNS packets or billable calls.

Strict success requires at least one result and total duration below 5000 ms. Nearest-rank median and p95 cover all runs. Subtracting measured pacing describes the same recorded run. It cannot undo effects of pacing on deadlines or cooldowns and does not measure MCP client latency. Pair by window and query ID. Counts measure availability, not relevance.

The handoff can change the order after a DDG validation timeout before the 1500 ms slow-failure threshold. Recorded provider duration excludes benchmark pacing, while the executor can include pacing. Treat a sub-threshold observation as a candidate and check the surrounding chain. The first provider of each process has no initial pacing.

## Offline verification

From the repository root run:

```sh
node --test evals/providers/dns-window-analysis.test.mjs
node evals/providers/dns-window-analysis.mjs
```

The second command reads all six sanitized reports and checks build identity, query IDs, serial execution, time separation, request limits, source counts and timing arithmetic. It makes no provider requests.

For a separately authorized repeat, use a clean checkout of protocol commit 60da03f with the locked dependencies and Node 24.22.0. Compile b2b4cac and fe6bf0a with the repository TypeScript compiler and the same tsconfig, setting --outDir to .cache/341/before and .cache/341/after respectively under the protocol checkout. Copy the unchanged package.json to .cache/341/package.json for version resolution. Run node evals/providers/dns-window-live.mjs --live SLOT from the root for slots 0 through 5 in order, with at least two seconds between processes and at least 301 seconds between starts of even slots. Existing receipts cannot be overwritten.

## Results on 2026-12-29 UTC

| Window start | First build | Old strict | New strict | Old max ms | New max ms | Old / new admissions |
| ------------ | ----------- | ---------: | ---------: | ---------: | ---------: | -------------------- |
| 14:25:21     | #338        |       9/10 |      10/10 |       5062 |       2355 | 12 / 11              |
| 14:30:24     | #340        |      10/10 |      10/10 |       2110 |       2302 | 11 / 12              |
| 14:35:26     | #338        |      10/10 |      10/10 |       2569 |       2189 | 12 / 12              |

| Revision | Resultful | Strict | Median / p95 / max ms | Strict minus pacing | Median / p95 / max ms minus pacing |
| -------- | --------: | -----: | --------------------- | ------------------: | ---------------------------------- |
| #338     |     30/30 |  29/30 | 1690 / 3601 / 5062    |               30/30 | 181 / 1053 / 3562                  |
| #340     |     30/30 |  30/30 | 1686 / 2302 / 2355    |               30/30 | 175 / 796 / 851                    |

All 30 pairs retained results. Only q001 in the first window changed strict status. The old run spent 1504 ms on a DDG error, 1500 ms on pacing and 2058 ms on successful Bing recovery. It took 3562 ms excluding pacing. Each build used 35 free admissions and returned 300 Bing items, with one empty retry before and two after. No Marginalia attempts occurred.

**No DNS validation timeouts occurred in either revision.** DDG recorded three challenges in each arm and 26 old versus 27 new backoff skips. Only seven DDG attempts across 60 searches reached transport. Neither build encountered consecutive validation failures. The sample shows 30/30 strict successes on the new build but cannot attribute the observed tail difference to the new ordering. A deterministic validation stall in provider-validation-timeout.test.ts remains the direct evidence for the branch. For future live checks, sample independent first requests across longer intervals while keeping the request budget bounded.
