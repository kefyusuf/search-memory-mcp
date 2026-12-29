# Shared fallback latency target (#328)

[user] Reduce lost results and improve resultful completion strictly below five seconds.

[agent] The first implementation starts one monotonic 5000 ms target per fallback execution. It includes prior provider work and benchmark pacing. The executor passes the absolute target only to eligible closed DDG with a closed Bing peer or Bing with an eligible closed, uncached Marginalia peer. The latter excludes deferred continuations. Aggregate and single-source calls retain their existing behavior.

At DDG fetch or after the mandatory Bing retry delay, subtract 1800 ms for recovery and 100 ms for completion from the time left. Round down and clamp to 500–1500 ms for DDG or 500–2000 ms for the optional Bing retry. The reserve is a starting estimate allowing a 1500 ms provider-start interval and 300 ms for a direct response in the controlled benchmark. It also applies without pacing. These constants are tuning choices, not a guaranteed allocation. If the target has already elapsed, retain the previous 1500/1000 ms allowances. A tighter caller cancellation or provider deadline still wins.

Initial Bing fetch, upstream waits and final recovery retain their existing limits. The soft target can be exceeded. A shorter allowance may discard a valid late response, and a longer retry can delay Marginalia. No extra request, source reordering or speculative dispatch was added.

## Controlled comparison

The original seven inputs from [#326](controlled-recovery-v1.md) remain unchanged. The first three DDG timeout paths still take 3100, 4900 and 5200 ms. Following a challenge and first Bing empty, the retry starts at 2300 ms and gets 800 ms instead of 1000 ms. The four totals move from 4900/5000/6000/4900 to 4700/4800/5800/4700 ms. The last case remains empty. Resultful completion stays 6/7 and strict success changes from 3/7 to 4/7.

Additional unpaced fixtures recover 1500 ms and 1200 ms Bing retries after 0 and 1000 ms of prior work respectively. With 2000 ms of prior work, the same 1200 ms retry times out and the empty peer cannot recover. After target exhaustion, the 700 ms retry still succeeds at 6000 ms total. A separate stalled retry with a 1200 ms recovering peer regresses from 3950 to 4950 ms including pacing. These selected cases do not establish net live improvement.

Run npm test -- controlled-fallback fallback-tail native-fallback-timeout for the focused suite. The frozen #324 analyzer assumes fixed limits and must not be used to infer adaptive timeout durations.
