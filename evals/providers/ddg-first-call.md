# First-call DDG timeout investigation (#335)

The 1,500 ms signal applies to fetch when Bing is ready. Attempt timing also includes synchronous parsing. JavaScript cannot deliver the timer during a blocked event loop. The original #334 receipt had no phase or event-loop measurements, so its specific cause is unresolved.

With a populated HF_HOME and a fresh build, run node evals/providers/q005-timing.mjs client with DDG_FIXTURE set to cold (normal startup), disabled (no model work), or stall (deliberate 4,695 ms main-thread block). These controlled cases intercept provider transport and run only the first SDK call. The maximum gap between 10 ms timer ticks includes the final partial interval. Each cell is one observation in ms.

| Fixture  | #333 DDG / max gap / RPC | #335 DDG / max gap / RPC |
| -------- | ------------------------ | ------------------------ |
| cold     | 1501 / 813 / 2092        | 1501 / 667 / 1592        |
| disabled | 1514 / 78 / 2100         | 1500 / 64 / 1575         |
| stall    | 4703 / 4704 / 5551       | 4704 / 4705 / 4796       |

Only the injected stall reproduced the large overrun. The new order avoids a Marginalia wait page when Bing succeeds. This can change the winning source when Marginalia would have returned immediately. Empty Bing still allows recovery. Native timeout delivery and the last available provider remain uncapped by the soft five-second target.

## Live SDK observations

Three fresh stdio processes per window, two public calls each, four seconds of settling excluded, six request admissions per call at most. All calls missed cache and returned five Bing results. The first window used an intermediate policy that only prioritized Bing after a challenge or when at most 1,800 ms remained. Test activity overlapped part of that window. These windows are not a paired speed comparison.

| Policy       | First RPC (ms)     | q005 RPC (ms)     | Strictly below 5 s |
| ------------ | ------------------ | ----------------- | ------------------ |
| Intermediate | 8540, 6336, 10227  | 5093, 4093, 4728  | 2/6                |
| Final        | 8503, 11730, 13313 | 15835, 3403, 5905 | 1/6                |

The final policy went directly to Bing on DDG errors at 1511, 1507 and 1505 ms. Three earlier validation timeouts kept Marginalia first. No live DDG attempt repeated the original overrun. Bing alone took 5713, 13644, 8950, 1776, 11109 and 4266 ms in call order. The longest Bing body took 8673 ms. Investigate bounded Bing transport when another source is healthy, measuring lost results alongside latency.
