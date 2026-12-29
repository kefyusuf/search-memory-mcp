# q005 recovery and MCP timing (#332)

[user] Reduce Bing-empty to Marginalia latency and separate benchmark pacing from client latency.

The historical #330 miss took 5601 ms including 3014 ms of pacing. Two Bing responses and two Marginalia responses were processed. Reuse a DOMParser per fixed provider origin, close its bootstrap window immediately, and parse each page into a fresh inert document. Preserve the existing selectors, challenge checks, URL policy, provider order, pacing and mandatory waits.

## Measurements

[agent] Node 24, Windows. The parser fixture runs two clean Bing empties and one Marginalia result per sample, excluding the wait page. After five warmups, 50 samples yielded median/p95 11.42/24.85 ms on d70158e and 1.47/3.05 ms on the final build. These small synthetic pages isolate CPU work. The observed median difference of about 10 ms cannot eliminate the historical 601 ms overrun.

Each controlled process first issues q001 to establish DDG challenge cooldown, then uses the public q005 query. At the guarded transport boundary the fixture supplies two 115 ms Bing empty pages and two 490 ms Marginalia pages including a one-second countdown. Native retry and continuation waits remain active. The real MCP SDK client launches the built server over stdio with a fresh SQLite database, cached model files and cross-lingual expansion disabled. Client times cover callTool through response, excluding connection, warmup and a four-second settling interval. No LLM inference is included.

| Final build, ms                     | Run 1 | Run 2 | Run 3 | Median | Resultful below 5 s |
| ----------------------------------- | ----: | ----: | ----: | -----: | ------------------: |
| Paced provider benchmark            |  5551 |  5552 |  5538 |   5551 |                 0/3 |
| Measured pacing within that row     |  3021 |  3014 |  3019 |   3019 |                 n/a |
| Separate unpaced provider run       |  2529 |  2532 |  2530 |   2530 |                 3/3 |
| MCP stdio with controlled transport |  3262 |  2556 |  2601 |   2601 |                 3/3 |

All controlled q005 calls recovered through Marginalia. Each SDK q005 was a cache miss. The single original paced run took 5558 ms including 3018 ms pacing. The original controlled SDK run took 3658 ms after settling (4763 ms in a preliminary run without settling). Process startup and embedding activity vary. These samples do not establish a causal end-to-end speedup. The paced target remains unmet in this fixture.

One separate live SDK probe on the intermediate parser build used a fresh database and two public searches with a six-admission cap per call. Warmup took 2672 ms. q005 took 647 ms and returned five Bing items after DDG backoff. No live Marginalia recovery occurred. The final build subsequently closed the bootstrap window immediately and restored the original Turkish locale expression. Only controlled runs were repeated on the final build.

After npm run build, run node evals/providers/q005-parse.mjs and node evals/providers/q005-timing.mjs with paced, unpaced or client as the mode. Client mode requires HF_HOME pointing at cached pinned model files. The explicit --live mode uses external providers. Retained JSONL rows are in execution order, with paced and unpaced rows followed by SDK warmup and q005 per controlled round.
