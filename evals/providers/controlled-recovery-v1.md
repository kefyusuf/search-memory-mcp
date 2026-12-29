# Controlled fallback recovery after #323

[user] Verify DDG and Bing retry timeout recovery, Marginalia handoff and strict five-second consistency after #325.

[agent] These deliberately selected boundary cases exercise merged product code at 4dee9e1. They do not estimate live frequencies. Each row starts a fresh default DDG, Marginalia, Bing fallback search. Transport is simulated at the guarded fetch boundary. No external traffic is generated. Virtual time drives delays and AbortSignal deadlines. The benchmark adds 1500 ms before each subsequent provider start. Exactly 5000 ms and fast empty outcomes both fail the resultful target.

| Scenario                                        | Selected source | Total ms | Benchmark pacing ms | Remaining ms after removing pacing | Resultful under 5 s |
| ----------------------------------------------- | --------------- | -------: | ------------------: | ---------------------------------: | ------------------- |
| DDG timeout, direct recovery                    | Marginalia      |     3100 |                1500 |                               1600 | yes                 |
| DDG timeout, deferred wait, Bing 300 ms         | Bing            |     4900 |                3000 |                               1900 | yes                 |
| DDG timeout, deferred wait, Bing 600 ms         | Bing            |     5200 |                3000 |                               2200 | no                  |
| Bing retry timeout, direct recovery             | Marginalia      |     4900 |                3000 |                               1900 | yes                 |
| Bing retry timeout, direct recovery at boundary | Marginalia      |     5000 |                3000 |                               2000 | no                  |
| Bing retry timeout, full Marginalia wait        | Marginalia      |     6000 |                3000 |                               3000 | no                  |
| Bing retry timeout, empty Marginalia            | none            |     4900 |                3000 |                               1900 | no                  |

Six of seven returned results. Three of seven returned results strictly below five seconds. The first three had DDG time out at 1500 ms against a 4000 ms response. Marginalia took 100 ms and either returned a result or deferred its wait before Bing. A timeout alone does not confirm a challenge.

The last four received a DDG challenge at 400 ms. Bing returned a clean empty after 150 ms, waited 250 ms and aborted a simulated late positive retry at 1000 ms. Marginalia returned a direct response after 100 ms or 200 ms, or took two 100 ms responses with a full 1000 ms wait between them. The empty case demonstrates that a late Bing result can be lost when recovery fails. These rows share a 4800 ms subtotal before the Marginalia response, leaving strictly less than 200 ms for recovery.

Two separate tests use native Node timers and stalled local transport without benchmark pacing. Both check timeout before successful Marginalia recovery. The Bing test uses the Bing/Marginalia pair. These tests check cancellation ordering and availability only and are excluded from the seven-row denominator. Removing benchmark pacing arithmetically does not measure client latency. The live #324 panel observed no expiry and remains separate.

Run npm test -- controlled-fallback native-fallback-timeout fallback-tail to reproduce the controlled checks and existing regression tests.
