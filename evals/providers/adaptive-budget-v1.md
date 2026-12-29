# Adaptive fallback observations after #329

[user] Measure resultful completion below five seconds and result availability at separate times.

[agent] Three fresh processes starting at least 300 seconds apart on merged 806ed50. Each runs the unchanged wider-repeat-v1 panel of ten English/Turkish queries three times in default fallback order. Concurrency one, 1500 ms pacing and at most 100 free admissions per process. No paid, additional or replacement traffic. Keep all failures and empty outcomes. No manual builds or tests during windows.

Count positive results strictly below 5000 ms including pacing. Use nearest-rank percentiles on all searches. Report source items, first/later repetitions, DDG and Bing retry timer settings, observed timeouts and recovery. The standalone serial observer temporarily forwards AbortSignal.timeout calls during each provider invocation and records requested durations. A configured timer does not imply expiry. Keep #324 separate. Nearby windows cannot establish causality, relevance or sustained performance.
