# Marginalia priority during a DDG challenge cooldown (#350)

[user] Reduce dependence on Bing during DuckDuckGo (DDG) cooldown while keeping resultful fallback searches below five seconds.

**The final live MCP session returned results on 6/6 calls below five seconds.** Marginalia answered q004 without Bing after a short wait. Bing supplied the other five answers, including two recoveries after empty Marginalia pages. The two earlier paced development panels recorded 49 Bing wins in 50 searches. The cohorts differ in size, timing and runtime. They do not establish a sustained change in Bing dependence.

## Routing

[agent] Keep Bing first on the search that detects a DDG challenge. After five seconds of confirmed cooldown, admit at most one initial Marginalia trial at a time per health tracker. Space starts by at least ten seconds. A new challenge period starts a fresh grace period. No prior Marginalia hit is needed. The grace period protects the immediate follow-up measured in [#318](challenge-headroom-v1.md).

Both peers must have closed circuits. Marginalia must support wait handoff, have no exact cached empty and be followed directly by healthy Bing. The decision uses elapsed time, independent of query identity. It does not acquire a DDG probe or extend backoff. Aggregate mode and the configured provider order are unchanged.

- **First page.** Admit a trial with at least 3000 ms remaining. That covers a 900 ms fetch, the ordinary 2000 ms Bing floor and a 100 ms completion margin. At dispatch, use the remainder of the existing 1800 ms recovery reserve, with a 900 ms floor. After 600 ms of prior work, allow 1200 ms. After 1500 ms of benchmark pacing, allow 900 ms.
- **Short wait.** Wait at most one second before Bing, only when the full 2500 ms Marginalia budget fits alongside 2100 ms for Bing and completion. The requested delay must also leave at least 1000 ms for the continuation. Never shorten a requested delay. Longer or tighter feasible waits yield immediately to Bing. After a Bing miss the deferred continuation can resume once, charging the requested wait against the original budget.
- **Recovery.** A usable result avoids Bing. Empty, filtered or failed results leave Bing available. A local cutoff clears recent-success evidence without opening the circuit or caching an empty. A real network failure, challenge or rate limit still affects health. No speculative parallel requests or duplicate first pages are sent.

The five-second target is soft. A last source can still run long. A first page cut off before returning a hit can still lose a result if Bing fails too. Short waits can cost a second request and add latency when Bing is already fast.

## Live observations before short-wait support

Each panel used a fresh process, normal health and cache behavior, and the [same ten public queries](wider-repeat-v1.jsonl) in English and Turkish. The two builds differ. These panels are descriptive and measure parsed availability, without grading relevance. [#347](bing-window.md) previously recorded 40/40 Bing wins on each of its two builds.

| Build and receipt                                      | UTC on 2026-12-29 | Hits under 5 s | Median / p95 / max ms | After subtracting pacing ms | Bing calls / wins | Bing items / total | Admissions |
| ------------------------------------------------------ | ----------------- | -------------: | --------------------: | --------------------------: | ----------------: | -----------------: | ---------: |
| [Fixed 900 ms, `8cceba0`](cooldown-priority-live.json) | 21:58:14–21:59:13 |          30/30 |    1686 / 3535 / 3832 |             172 / 700 / 822 |           29 / 29 |          290 / 291 |         37 |
| [Adaptive, `69bf74c`](cooldown-priority-revised.json)  | 22:06:07–22:06:48 |          20/20 |    1677 / 3423 / 3491 |             170 / 475 / 612 |           20 / 20 |          200 / 200 |         25 |

- DDG challenged on each first search and was skipped on the following 29 and 19 searches. The first q002 took 1712 and 1665 ms respectively.
- The only direct Marginalia win was q010 in pass two of the fixed panel. It returned one item in 1785 ms. Its counterpart on the adaptive build requested a one-second wait and handed off to Bing.
- Of eight deferred pages, six requested one second and two requested two seconds. Bing recovered every handoff. No continuation started. The fixed build saw two successful Bing retries. The longest search, q005 on pass two, included 3010 ms of pacing, 265 ms for Marginalia and 557 ms for Bing including its retry. The adaptive build had no retries. Its slowest search was q004 on pass one with 3016 ms of pacing.
- All 383 checked source, build, runner, lockfile and corpus identities stayed unchanged within each panel. Total usage was 62 admissions under a combined ceiling of 100, concurrency one, zero rejections, zero transport failures and zero paid requests. No outcome was replaced. The pacing itself leaves too little time to admit the final short-wait path. The unobserved continuations cannot be counted as wins.

A strict hit needs at least one item and elapsed time below 5000 ms, including pacing. Percentiles use nearest rank over every search. Adjusted times subtract measured pacing per row before ranking. That cannot reproduce an unpaced run or measure MCP client latency. One host, short windows, shared state and changing upstream responses limit inference about sustained reliability.

## Final MCP validation

### Live SDK results

The [final client transcript](cooldown-priority-client.jsonl) records one session on `40a596e` from 03:04:47 to 03:05:19 UTC on 2026-12-30. All six searches missed the cache and returned five items each. Nearest-rank p50 / p95 / maximum were 612 / 1560 / 1560 ms. The slowest call had 3440 ms of headroom. These are SDK round trips, including any provider wait but excluding process startup and the gap between calls.

| Query | Elapsed ms | Provider path                                                    | Admissions |
| ----- | ---------: | ---------------------------------------------------------------- | ---------: |
| q001  |        612 | DDG challenge, Bing hit                                          |          2 |
| q002  |       1560 | DDG backoff, Marginalia empty after 1005 ms of waiting, Bing hit |          3 |
| q003  |        170 | DDG backoff, Bing hit                                            |          1 |
| q004  |       1389 | DDG backoff, Marginalia hit after 1006 ms of waiting             |          2 |
| q005  |        179 | DDG backoff, Bing hit                                            |          1 |
| q006  |       1537 | DDG backoff, Marginalia empty after 1007 ms of waiting, Bing hit |          3 |

Three eligible opportunities produced one Marginalia win. Bing ran and won five times, supplying 25 of 30 items. The two misses each used two Marginalia admissions before Bing. The client used 12 of 36 permitted admissions, with no transport failures, rejections or overlap. All 385 checked identities were stable. The entire study used 74 of 100 allowed admissions and no paid APIs.

This single session deliberately spaced calls to expose the cooldown path. It does not predict provider shares under a different request cadence. No alternate provider was queried after a hit. A sustained comparison would need time-separated client sessions and the previous ordering under comparable conditions.

### Controlled responses

The [stdio transcript](cooldown-priority-stdio.jsonl) records three rounds of each case. The real MCP SDK launched the built server with fresh SQLite storage and called `web_search`. A controlled q001 challenge warmed up each process. A 5200 ms gap aged the cooldown before timing q005 from `callTool` to the reply. Both responses from Marginalia take 250 ms each in the fixture. Bing returns a hit after 200 ms. Provider transport is simulated, embeddings are disabled and cross-lingual expansion is off. Each target was a cache miss with one item and two transport admissions.

| Requested wait | q005 source                    | Durations ms     | Median ms | Hits under 5 s |
| -------------- | ------------------------------ | ---------------- | --------: | -------------: |
| 1 second       | Marginalia after the full wait | 1536, 1553, 1549 |      1549 |            3/3 |
| 2 seconds      | Bing after handoff             | 479, 481, 482    |       481 |            3/3 |

The one-second case recorded 1004, 1008 and 1015 ms of actual waiting. It skipped all three Bing calls. The two-second case issued no continuation. The earlier adaptive implementation handed the one-second case to Bing.

### Final live SDK protocol

[agent] The two development panels ended before short-wait support. Their pacing cannot exercise this new path. Qualify the final build separately with one fresh SDK session using `node evals/providers/q005-timing.mjs --live --cooldown-panel`. Keep the first six public queries in file order and all six outcomes, including q001. There is no forced challenge or prior success. Leave 5200 ms between replies and subsequent calls, outside the timer. This spacing deliberately makes the grace period observable. The SDK sends only the query text, so locale resolution follows normal tool behavior.

Use the same model-disabled client configuration and fresh SQLite database as the controlled trial. Run one search at a time, with the default three free providers and at most five returned items per search. Each tool call has a ceiling of six transport admissions, including retries and redirects. Six calls permit at most 36 admissions, keeping overall usage at or below 98 including the earlier 62. No replacement searches. Report client elapsed time, strict hits, winners and wait or retry evidence separately. A controlled dry run uses `node evals/providers/q005-timing.mjs priority 1 --cooldown-panel`.

## Controlled comparisons

A ten-search panel shares a tracker, challenges DDG at 400 ms, returns a Bing hit in 250 ms and adds 1500 ms before every subsequent provider execution. The control suppresses only trial admission. These tests use real parsers and simulated time.

| Scenario                               | Bing calls | Marginalia wins | Network admissions | Hits under 5 s | Max ms |
| -------------------------------------- | ---------: | --------------: | -----------------: | -------------: | -----: |
| Previous ordering                      |         10 |               0 |                 11 |          10/10 |   2150 |
| Direct page, 400 ms                    |          8 |               2 |                 11 |          10/10 |   2150 |
| Slow first page, 1600 ms               |         10 |               0 |                 13 |          10/10 |   4150 |
| Empty page, 400 ms                     |         10 |               0 |                 13 |          10/10 |   3650 |
| One-second wait requested after 400 ms |         10 |               0 |                 13 |          10/10 |   3650 |

With no pacing, the following mock transports ran with real Node timers. The tracker was aged to the start of an eligible cooldown. Each cell is a single observation. The fixed cutoff lost a 1600 ms hit while Bing stayed empty. This motivated using spare recovery time. Short waits then became the main opportunity after the two live panels.

| Responses                                       | Previous ordering     | Fixed cutoff          | Adaptive cutoff       | Final trial           |
| ----------------------------------------------- | --------------------- | --------------------- | --------------------- | --------------------- |
| Marginalia empty at 400 ms, Bing hit at 3500 ms | No hit in 3583 ms     | Bing in 3931 ms       | Bing in 3929 ms       | Bing in 3927 ms       |
| Marginalia hit at 1600 ms, Bing empty twice     | Marginalia in 2402 ms | No hit in 1687 ms     | Marginalia in 1616 ms | Marginalia in 1603 ms |
| One-second wait, Bing empty twice               | Marginalia in 2317 ms | Marginalia in 1525 ms | Marginalia in 1516 ms | Marginalia in 1522 ms |
| One-second wait, healthy Bing                   | Bing in 264 ms        | —                     | —                     | Marginalia in 1378 ms |
| Two-second wait, healthy Bing                   | Bing in 265 ms        | —                     | —                     | Bing in 527 ms        |

The previous-order column used the control paired with the final trial. The last two cases were added for that comparison. In the one-second case with empty Bing, the final trial used two requests instead of four. With healthy Bing it used two instead of one.

Boundary tests also retain the adverse cases. Exactly 5000 ms fails the strict target. A double empty fails despite finishing in 1150 ms. A stalled continuation followed by a 2000 ms Bing hit takes 4500 ms. A 1600 ms DNS lookup triggers the existing 1000 ms guard. With 1000 ms of prior work the local 900 ms cutoff fires first. Only the former counts as a provider outage. Neither late DNS answer sends an HTTP request.

## Reproduction

The following checks are offline after installing the locked dependencies. The native timing option uses real timers with mock responses. Each priority command runs a fresh SDK session.

```powershell
npm run build
npm test -- cooldown-priority marginalia-dns
$env:COOLDOWN_PRIORITY_NATIVE = '1'
npm test -- cooldown-priority -t "compares both orders"
node evals/providers/q005-timing.mjs priority 1
node evals/providers/q005-timing.mjs priority 2
```

[agent] The live protocols were committed before their respective calls. The first panel used the command below at `8cceba0`. The confirmation at `69bf74c` used `--repeats 2 --max-requests 60` after 37 admissions in the first panel. The limit covers failed prechecks, redirects, retries and continuations. For an authorized repeat, choose a new output file and a fresh process per panel.

```powershell
$env:SEARCH_PROVIDERS = 'duckduckgo,marginalia,bing'
node scripts/benchmark-providers.mjs --live --mode fallback --limit 10 --repeats 3 --delay 1500 --concurrency 1 --max-requests 100 --json new-panel.json evals/providers/wider-repeat-v1.jsonl
```
