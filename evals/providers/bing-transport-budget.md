# Bing transport budget (#337)

The first Bing fetch uses the remaining fallback time less the existing 1800 ms recovery reserve and 100 ms completion margin, with a 2000 ms floor. At the start of a five-second window this gives 3100 ms. The floor preserves room for a response like the 1776 ms live hit in #335 after 1511 ms of DDG work. It trades some recovery time for result availability. One signal spans validation, redirects, connection, headers and body. A timeout cannot turn a partial body into a clean empty retry.

The executor only supplies this budget with an eligible, healthy, untried Marginalia peer without a cached empty. Bing as the last option retains its 15-second total. The five-second goal remains soft. A healthy circuit does not guarantee a hit and a slow Bing result can still be lost.

## Controlled results

Run npm test -- fallback-tail. With fake timers, the original first fetch timed out at 15000 ms in all three stall fixtures. The same 1200 ms recovery now returns one result in each case, with no additional Bing request.

| Stall                        | Prior work (ms) | Bing (ms) | Total (ms) |
| ---------------------------- | --------------: | --------: | ---------: |
| Headers                      |               0 |      3100 |       4300 |
| Body after 900 ms of headers |               0 |      3100 |       4300 |
| Body after 900 ms of headers |            1500 |      2000 |       4700 |

Separate fixtures retain a 5500 ms Bing hit both alone and with a cached-empty peer, a 1900 ms hit with recovery available, and caller cancellation at 100 ms.

## Live SDK sample

Three fresh stdio processes using the q005 timing panel, no replacement calls. Five RPCs started. Three returned five Bing hits each and only one finished successfully under five seconds. No live timeout of the new first-fetch budget was confirmed.

- Process 1: warmup 13248 ms including a last-source Bing hit at 9751 ms. q005 3214 ms including DDG 1507 ms and Bing 1591 ms.
- Process 2: warmup returned a tool error. The harness stopped before recording timing or starting q005. Cause unknown.
- Process 3: a local diagnostic observer retained sanitized provider phases on error. Warmup failed at 17732 ms after two validation timeouts and a 15009 ms last-source Bing attempt including an empty retry. q005 succeeded at 5317 ms including two validation timeouts and Bing at 3187 ms.

The sample does not establish a live success-rate improvement. The consecutive DDG and Marginalia validation timeouts consumed about two seconds before last-source Bing in three observed calls.
