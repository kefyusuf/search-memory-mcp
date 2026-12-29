# Fallback budget observations after #323

[user] Measure result availability and completion below five seconds with the new DDG and Bing retry limits.

[agent] Three fresh processes at least 300 seconds apart, unchanged wider-repeat-v1 corpus, three repetitions per process, concurrency one, 1500 ms pacing, maximum 100 free admissions each. No paid traffic, forced exposure, replacement or extra diagnosis. Retain all outcomes. No manual tests or builds during traffic.

Record the actual fourth executor argument for DDG and Bing. Only eligible DDG calls and eligible Bing calls with an observed empty retry use the shorter budgets. Count native TimeoutError separately from eligibility. Errors alone do not identify which timer fired. Keep all failed, empty and slow rows. Use resultCount > 0 and durationMs < 5000 including pacing, nearest-rank percentiles over all rows. Compare #320 separately. These nearby windows cannot establish causal improvement or sustained performance. Provider-only timings exclude model inference.

## Observations

Product commit be6f7df, protocol and measured runner fd98a98. The published runner adds a comment explaining suppressed diagnostics. The frozen manifest covers 424 inputs including the original runner. From the repository root with that commit available and the same Node 24 build, run `python evals/providers/fallback-limits-v1-analyze.py` for offline replay. The three JSON receipts retain all outcomes. Start intervals were 309.051 and 312.364 seconds.

| UTC start on 2026-12-29 | Resultful under 5 s | Median ms | p95 ms | Max ms | DDG ms | Bing retries |
| ----------------------- | ------------------- | --------- | ------ | ------ | ------ | ------------ |
| 07:08:39                | 30/30               | 1711      | 1971   | 2140   | 400    | 0            |
| 07:13:48                | 30/30               | 1716      | 2145   | 2533   | 654    | 1            |
| 07:19:01                | 30/30               | 1674      | 2046   | 2167   | 447    | 1            |

All 90 searches returned results strictly below five seconds. Pooled median 1699 ms, p95 2046 ms, maximum 2533 ms. First repetitions 30/30, later 60/60, English and Turkish each 45/45. q002 was 9/9 with first margins 3316, 3162 and 3338 ms and a maximum duration of 1838 ms. Free admissions totaled 95/300 with zero transport failures or rejections and peak concurrency one.

All three DDG calls used the 1500 ms fetch limit and returned challenges before expiry. The other 87 DDG records were cooldown skips. All 90 Bing calls had an eligible peer. Only two used the 1000 ms retry limit. Window 2 q001 repeat 3 took 645 ms for the whole Bing invocation and 2145 ms overall. Window 3 q005 repeat 3 took 534 ms and 2046 ms respectively. Both returned ten items. No native timeout, terminal Bing failure or Marginalia invocation occurred. No conclusion about late results lost to timeout or recovery after expiry is possible.

The prior #320 panel also recorded 90/90 strict and all Bing, with p95 2106 ms and maximum 2208 ms. The new p95 was 60 ms lower and maximum 325 ms higher. All 899 items came from Bing, including nine for window 3 q010 repeat 3 without a retry. #320 had 900 items. The count difference does not demonstrate a timeout loss. Neither panel establishes relevance or sustained performance under slow upstream conditions.
