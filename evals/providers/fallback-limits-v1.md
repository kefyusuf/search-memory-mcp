# Fallback budget observations after #323

[user] Measure result availability and completion below five seconds with the new DDG and Bing retry limits.

[agent] Three fresh processes at least 300 seconds apart, unchanged wider-repeat-v1 corpus, three repetitions per process, concurrency one, 1500 ms pacing, maximum 100 free admissions each. No paid traffic, forced exposure, replacement or extra diagnosis. Retain all outcomes. No manual tests or builds during traffic.

Record the actual fourth executor argument for DDG and Bing. Only eligible DDG calls and eligible Bing calls with an observed empty retry use the shorter budgets. Count native TimeoutError separately from eligibility. Errors alone do not identify which timer fired. Keep all failed, empty and slow rows. Use resultCount > 0 and durationMs < 5000 including pacing, nearest-rank percentiles over all rows. Compare #320 separately. These nearby windows cannot establish causal improvement or sustained performance. Provider-only timings exclude model inference.
