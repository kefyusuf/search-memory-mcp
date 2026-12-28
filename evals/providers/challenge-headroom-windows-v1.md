# Time-separated challenge-cooldown headroom and source observations — issue #320

[user] Merge #319 after Docker CI passes, then measure q002 headroom, result-source effects and resultful fallback completion below five seconds at separate times.

## Prespecified protocol

[agent] Exactly three fresh-process windows, starts at least 300 seconds apart, no overlap. Each uses unchanged `wider-repeat-v1.jsonl`, ten alternating English/Turkish queries, three repetitions, default DDG/Marginalia/Bing fallback, concurrency one, 1,500-ms logical-start pacing and at most 100 free admitted transport attempts (300 total). No paid calls, selected queries, forced challenge/recovery/retry, extra provider diagnosis or favorable replacement. Retain every failed, empty, slow, backoff and rejected outcome. Admission counts are not packet-level wire proof. This task-specific protocol is not a permanent gate.

Preserve product policy merged in #319 at `6a4ec003368c3ed118f782077320da467ba10017`: source eligibility, routing, challenge classification, caches, cooldowns, probe admission, deadlines, upstream waits, pacing, retries and URL/socket safety. No instrumentation or product change. Commit protocol/analysis/fixtures before traffic, complete local build/checks, then freeze source/build/script/dependency/corpus identities. No manually launched builds/tests overlap live windows. Local provider/query-cache/health/prevalidation state resets per process and persists within a window; OS/network/upstream/automatic-CI activity is uncontrolled. q002 follows q001 and is not an isolated cold-network request.

Primary success: resultCount > 0 and total duration **strictly below 5,000 ms including pacing**. Exactly 5,000 and fast empty fail. Nearest-rank percentiles include all outcomes. Report per-window and pooled 90-run overall/first/later/query/locale/source cohorts; all nine q002 total durations, signed headroom, pacing, source and provider paths; every adverse search; phase/counter/cache/health/deferred/resumed/retry/timeout states and network budgets. Headroom alone never counts resultlessness as success.

Report observed Bing-before-Marginalia and DDG-backoff paths, source/result-item distribution and actual recovery after Bing empty/error. These signatures show reported execution order, not exact cooldown reason, an unexecuted source's availability/quality or cache-decision/socket timestamps. Existing exact reuse/recovery counters keep their definitions; missing optional counters mean zero only for this frozen implementation. Missing phases are not zero; overlapping DNS/URL/socket/header timings are not additive. Zero natural exposure cannot trigger extra queries.

Keep initial #318 and all three #316 historical panels as separate denominators; do not pool with the new 90. Different-time source and latency associations are not matched causal controls or independent-trial confidence. More foreground Bing can defer an otherwise available Marginalia result. No relevance equivalence, sustained/cross-day/region SLO, native MCP or model-inference latency claim. Verify offline reductions independently in Python and Node, including strict boundary/fast-empty, source/order, spacing/nonoverlap, retained adverse outcomes and all identities/hashes.

## Observations

Protocol/analysis/fixtures committed before traffic at `bd1d9f91afcad45eac3309276e0233b269f86788`. Product base is merged #319 at `6a4ec003368c3ed118f782077320da467ba10017`; its four PR workflows, including the full Docker build/scan/smoke job, passed before merging. **All 429 frozen identities remained unchanged**, including all 421 prior product identities. Node 24.22.0; no new dependency or product change.

| Window | UTC start                | UTC finish               | Resultful | Resultful <5s | p50 ms | p95 ms | Maximum ms | Admissions | Selected sources |
| ------ | ------------------------ | ------------------------ | --------: | ------------: | -----: | -----: | ---------: | ---------: | ---------------- |
| 1      | 2026-12-28T21:29:01.148Z | 2026-12-28T21:29:53.904Z |     30/30 |         30/30 |   1698 |   2181 |       2208 |         33 | 30 Bing          |
| 2      | 2026-12-28T21:34:20.428Z | 2026-12-28T21:35:12.064Z |     30/30 |         30/30 |   1685 |   2077 |       2153 |         32 | 30 Bing          |
| 3      | 2026-12-28T21:39:38.687Z | 2026-12-28T21:40:29.961Z |     30/30 |         30/30 |   1686 |   1745 |       2157 |         31 | 30 Bing          |

**90/90 resultful and strictly below five seconds**, p50 **1,688 ms**, p95 **2,106 ms**, maximum **2,208 ms**. First repetitions 30/30 strict, p95 2,181 ms; later 60/60 strict, p95 1,800 ms. English and Turkish each 45/45 strict. Actual start spacings **319.280 / 318.259 seconds**. **No final empty/error/exact-boundary/slow search was observed**; semantic provider challenges and retries remain in the ledger. No outcome was excluded or replaced.

### All nine q002 observations

Every row returned ten Bing results with reported path **DDG backoff -> Bing ok**. q002 follows q001 and shares process-local state, rather than representing isolated cold OS/network latency.

| Window / repeat | Total ms | Pacing ms | Headroom below 5,000 ms |
| --------------- | -------: | --------: | ----------------------: |
| 1 / 1           |     1731 |      1513 |                    3269 |
| 1 / 2           |     1748 |      1515 |                    3252 |
| 1 / 3           |     1684 |      1513 |                    3316 |
| 2 / 1           |     1671 |      1507 |                    3329 |
| 2 / 2           |     1676 |      1513 |                    3324 |
| 2 / 3           |     1695 |      1508 |                    3305 |
| 3 / 1           |     1682 |      1502 |                    3318 |
| 3 / 2           |     1699 |      1506 |                    3301 |
| 3 / 3           |     1672 |      1513 |                    3328 |

q002 **9/9 strict**, p50 **1,684 ms**, p95/max **1,748 ms**. First-repetition margins **3,269 / 3,329 / 3,318 ms**, versus the earlier #316 worst first margin of 298 ms and initial #318 first margin of 2,868 ms. Minimum margin across all nine is **3,252 ms**. The larger observed margins describe these windows; different-time observations do not isolate causal savings. The #318 paired fixture remains the separate controlled routing-mechanism evidence.

### Source exposure and retained limits

**All 90 selected sources were Bing, returning 900 result items.** All 90 reported paths placed Bing before Marginalia; 87 began with DDG already in backoff, and each process's first q001 observed a DDG challenge. Marginalia was never invoked. Compared descriptively with initial #318's 29 Bing/one Marginalia and #316's 27/3, 27/3, 25/5 source mixes, these windows show foreground concentration on Bing. They do not establish relevance/quality equivalence or a causal source-share change independent of network/provider conditions.

There were **no final Bing-empty/error outcomes**, no subsequent Marginalia recovery, no cached-empty/deferred/resumed records, no validation timer expiry and no low-history avoided-trip condition. Those mechanisms were not naturally exposed; do not count them as live-qualified or force additional traffic. The prior **9,058 / 5,472 / 10,114-ms** #318 searches remain evidence of cold DDG/Bing, slow Bing headers despite precheck reuse, and empty-Bing retry -> full Marginalia wait. This benign Bing panel does not close those tails or prove sustained five-second consistency.

### Every naturally occurring Bing retry

| Window / query / repeat | Total search ms | Pacing ms | Bing ms | Retry starts | Bing hops | Required retry wait ms | Final outcome   |
| ----------------------- | --------------: | --------: | ------: | -----------: | --------: | ---------------------: | --------------- |
| 1 / q005 / 1            |            2208 |      1506 |     702 |            1 |         2 |                    256 | 10 Bing results |
| 1 / q003 / 3            |            2106 |      1511 |     594 |            1 |         2 |                    262 | 10 Bing results |
| 2 / q005 / 1            |            2077 |      1510 |     567 |            1 |         2 |                    264 | 10 Bing results |

Three bounded clean-empty retry starts occurred in otherwise successful Bing invocation records, with the full existing wait retained. This shows observed retry-and-success paths, not the result of an unexecuted no-retry policy. Window three had no retry start. All 90 Bing invocations were ultimately ok, with 93 admitted hops; DDG added three challenge hops.

### Network, phase and exact counter evidence

**96/300 free admissions**, zero transport failures/rejections, peak concurrency one per window; no paid call, selected/forced query, extra provider diagnosis or favorable replacement. Zero transport failures does not erase the three DDG semantic challenge errors. Automatic CI/OS/network activity was not isolated; no manually launched builds/tests overlapped live windows.

Bing had **87 positive-prevalidation reuse hits**, including **54 at age 10–30 s** (18 per window); no avoided-trip condition. Counters include hops/retries, not independent DNS savings or proven connection reuse. There were six Bing invocation records with DNS prevalidation, 84 near-zero prevalidation records without DNS, and three with socket lookup observations. Marginalia/DDG had zero reuse hits in these windows.

| Bing phase          | Observations | p50 ms | p95 ms | Maximum ms |
| ------------------- | -----------: | -----: | -----: | ---------: |
| urlValidationMs     |           90 |      0 |     14 |         43 |
| dns4Ms              |            6 |     13 |     38 |         38 |
| dns6Ms              |            6 |     13 |     42 |         42 |
| socketLookupMs      |            3 |      5 |     17 |         17 |
| connectAndHeadersMs |           90 |     99 |    191 |        280 |
| bodyMs              |           90 |     54 |     93 |        270 |
| parseMs             |           90 |     21 |     51 |         72 |
| waitMs              |            3 |    262 |    264 |        264 |

Missing phases are not zero and overlapping DNS/URL/socket/header phases must not be added twice. Phase observations and health/reuse counters retain their original measurement semantics; favorable network phases limit causal interpretation of the lower live latencies.

### Separate historical denominators and validation

| Historical panel | Resultful | Resultful <5s | p95 ms | Maximum ms | Selected sources       |
| ---------------- | --------: | ------------: | -----: | ---------: | ---------------------- |
| Initial #318     |     30/30 |         27/30 |   9058 |      10114 | 29 Bing / 1 Marginalia |
| #316 window 1    |     30/30 |         30/30 |   3626 |       4424 | 27 Bing / 3 Marginalia |
| #316 window 2    |     30/30 |         30/30 |   3576 |       3660 | 27 Bing / 3 Marginalia |
| #316 window 3    |     30/30 |         30/30 |   4365 |       4702 | 25 Bing / 5 Marginalia |

Python's four boundary/window/retained-baseline/pooled-adverse fixtures and independent Node boundary/source/recovery/spacing fixtures passed. Build, source/test typechecks, qualification **26 passed**, lint, formatting and whitespace passed. The independent Node verifier recomputed every emitted window/pooled/historical outcome, source, route, phase, state, counter and adverse search and verified **429 frozen identities / 17 evidence hashes**. No runtime code changed; a new full local runtime suite was not needed for these evidence-only files, while PR CI is tracked separately.

Replay offline after the normal Node 24 dependency/build prerequisite:

```sh
python evals/providers/challenge-headroom-windows-v1-test.py
node evals/providers/challenge-headroom-windows-v1-verify.mjs --fixtures
python evals/providers/challenge-headroom-windows-v1-analyze.py
node evals/providers/challenge-headroom-windows-v1-verify.mjs
```

[agent] Follow-up recommendation: keep the cold-DDG/slow-Bing-header and terminal-empty-Bing -> Marginalia tails open in #246; investigate those phase records without changing existing waits/security or assuming this all-Bing panel covers independent-source recovery. No cross-day/region, relevance-equivalence or sustained SLO claim follows from these three closely spaced windows.
