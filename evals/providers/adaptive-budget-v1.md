# Adaptive fallback observations after #329

[user] Measure resultful completion below five seconds and result availability at separate times.

[agent] Three fresh processes starting at least 300 seconds apart on merged 806ed50. Each runs the unchanged wider-repeat-v1 panel of ten English/Turkish queries three times in default fallback order. Concurrency one, 1500 ms pacing and at most 100 free admissions per process. No paid, additional or replacement traffic. Keep all failures and empty outcomes. No manual builds or tests during windows.

Count positive results strictly below 5000 ms including pacing. Use nearest-rank percentiles on all searches. Report source items, first/later repetitions, DDG and Bing retry timer settings, observed timeouts and recovery. The standalone serial observer temporarily forwards AbortSignal.timeout calls during each provider invocation and records requested durations. A configured timer does not imply expiry. Keep #324 separate. Nearby windows cannot establish causality, relevance or sustained performance.

## Results

Protocol and runner committed at 445bf2d before traffic. All 427 frozen inputs matched. Start intervals were 318.252 and 309.588 seconds on 2026-12-29 UTC.

| Start UTC | Resultful | Resultful under 5 s | Median ms | p95 ms | Max ms | Admissions |
| --------- | --------- | ------------------- | --------- | ------ | ------ | ---------- |
| 07:47:42  | 30/30     | 29/30               | 1700      | 2216   | 5601   | 36         |
| 07:53:01  | 30/30     | 30/30               | 1686      | 2065   | 2178   | 33         |
| 07:58:10  | 30/30     | 30/30               | 1696      | 2201   | 2225   | 32         |

90/90 resultful, 89/90 strictly below five seconds (98.9%). All-outcome median 1694 ms, p95 2178 ms, maximum 5601 ms. First repetitions 30/30 strict, later 59/60. English 44/45 and Turkish 45/45. Free admissions 101/300, peak concurrency one, zero transport failures or rejections. All outcomes retained.

DDG used 1500 ms in each process and returned a challenge after 430, 434 and 400 ms respectively. The remaining 87 calls saw DDG backoff. No native timeout was reported. All six Bing retry timers exceeded the prior 1000 ms setting. Even the entire two-attempt Bing invocation including retry wait completed within 688 ms in every case. No retry needed the extra allowance, and no short allocation or expiry was observed.

| Window | Query / repeat | Retry limit ms | Full Bing ms | Selected   | Search ms |
| ------ | -------------- | -------------- | ------------ | ---------- | --------- |
| 1      | q003 / 1       | 1154           | 605          | Bing       | 2114      |
| 1      | q005 / 2       | 1207           | 525          | Marginalia | 5601      |
| 1      | q003 / 3       | 1182           | 563          | Bing       | 2075      |
| 2      | q001 / 3       | 1211           | 540          | Bing       | 2040      |
| 2      | q005 / 3       | 1193           | 557          | Bing       | 2065      |
| 3      | q003 / 3       | 1061           | 688          | Bing       | 2201      |

The only miss was window 1 q005 repeat 2. Bing stayed empty after retry (525 ms including 264 ms wait). Marginalia recovered ten results in 2062 ms including 1004 ms upstream wait. Benchmark pacing added 3014 ms. The 2587 ms remainder is arithmetic, not a measured client latency.

Bing supplied 880 items across 89 searches and Marginalia ten in one. Window 1 q002 repeat 1 returned just one item, and q001 repeat 3 returned nine. Neither involved a retry or timeout. All nine q002 searches were strict with median 1670 ms and maximum 1721 ms. A positive count alone does not measure relevance.

The separate [fixed-limit panel](fallback-limits-v1.md) had 90/90 resultful and strict, median 1699 ms, p95 2046 ms, maximum 2533 ms and 899 Bing items. Here the median fell 5 ms, p95 rose 132 ms and the maximum rose 3068 ms. The earlier panel never reached Marginalia. These different-time windows show no observed availability improvement and cannot attribute latency or item-count changes to the new policy.

Run python evals/providers/adaptive-budget-v1-analyze.py from the matching Node 24 build for offline replay. The three receipts contain the raw sanitized observations. The observer test checks timer forwarding, error propagation and restoration. The historical fixed-limit reducer is unsuitable for this panel.
