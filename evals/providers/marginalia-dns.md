# Marginalia recovery under DNS pressure (#343)

The reproduction commands here target commit `460cb93` from #344. For the current matrix with and without recent Marginalia success, see [adaptive Bing timing](adaptive-bing.md).

The paired live panel in [#341](dns-window.md) returned only Bing items and never hit a validation timeout. This offline study on 2fd7f29 forces a DDG validation timeout on every cold search. All 24 cells use the same synthetic query with different response profiles. This measures routing and time budgets. The profiles are equally weighted by design and cannot estimate public provider availability or relevance.

## Result

[agent] Retain both providers for now. In the unpaced matrix Marginalia returned 9 results after 18 unsuccessful Bing attempts. Eight finished below five seconds. Six of the nine added a result that the same search would lack without Marginalia. The remaining three changed which provider won. There were also three losses where Bing would have succeeded with its longer last-source allowance and Marginalia could not recover.

| Bing outcome with Marginalia available | Searches | Marginalia results | Successful under 5 s, unpaced | Successful under 5 s, paced |
| -------------------------------------- | -------: | -----------------: | ----------------------------: | --------------------------: |
| Clean empty twice                      |        6 |                  3 |                             3 |                           1 |
| No public DNS answer                   |        6 |                  3 |                             3 |                           1 |
| First fetch expired during DNS         |        6 |                  3 |                             2 |                           0 |
| All recovery opportunities             |       18 |                  9 |                             8 |                           2 |
| Fast Bing hit, no recovery needed      |        6 |                  0 |                             6 |                           6 |
| All default searches                   |       24 |                  9 |                            14 |                           8 |

The default chain delivered 15/24 results with either pacing setting. The 9 misses split equally between a Marginalia validation timeout, a clean empty and a repeated wait page classified as a challenge. A fast failure never counts toward the latency goal.

## Matched controls

For each pacing setting we ran the 24 combinations once and 10 independent controls. Pair each default row with the control that holds the remaining provider profile fixed. The same control can match several rows. The equivalent counts below are paired comparisons over the grid, not additional independent samples.

| Enabled after DDG | Unique cases | Matched hits / 24 | Matched strict / 24, unpaced | Matched strict / 24, paced |
| ----------------- | -----------: | ----------------: | ---------------------------: | -------------------------: |
| Both              |           24 |                15 |                           14 |                          8 |
| Marginalia alone  |            6 |                12 |                           12 |                         12 |
| Bing alone        |            4 |                12 |                           12 |                          6 |

With Bing absent, Marginalia succeeded on 3/6 unique profiles in 1200, 2600 and 3100 ms unpaced. Removing Bing would lose three fast Bing hits where Marginalia timed out, returned empty or was challenged. With Marginalia absent, Bing succeeded on 2/4 unique profiles. Its slow positive response took 4100 ms unpaced because the last source kept its full allowance.

The main tradeoff is in the slow Bing profile. With both peers available, DDG spends 1000 ms and Bing spends 2100 ms. A direct Marginalia hit then finishes at 3300 ms. A wait page with 400 ms DNS finishes at 4700 ms and one with 900 ms DNS takes 5200 ms. Separate boundary probes give 4999, 5000 and 5001 ms for 699, 700 and 701 ms DNS respectively. Only the first meets the strict target.

## Native timer check

Two Windows processes with Node 24.22.0 each repeated eight selected cases three times. These use the same offline stimuli with real Node timers and no pacing. A preliminary pass confirmed sources but did not retain individual times because console output was suppressed. Only the two complete timing logs are included below. The first used the native test alone and the second ran it after the deterministic cases.

| Bing       | Marginalia | Marginalia DNS ms | Process 1 totals ms | Process 2 totals ms | Strict successes |
| ---------- | ---------- | ----------------: | ------------------- | ------------------- | ---------------: |
| unresolved | direct     |               100 | 1576, 1493, 1497    | 1486, 1486, 1493    |              6/6 |
| empty      | wait       |               400 | 3230, 3239, 3236    | 3224, 3242, 3231    |              6/6 |
| slow       | wait       |               400 | 4748, 4752, 4742    | 4756, 4752, 4742    |              6/6 |
| slow       | wait       |               699 | 5051, 5045, 5035    | 5031, 5060, 5043    |              0/6 |
| slow       | late       |               900 | 5241, 5240, 5238    | 5253, 5262, 5241    |              0/6 |
| slow       | timeout    |              1200 | 4122, 4127, 4117    | 4117, 4122, 4112    |              0/6 |
| off        | late       |               900 | 3154, 3135, 3151    | 3131, 3138, 3163    |              6/6 |
| slow       | off        |                 - | 4124, 4115, 4124    | 4127, 4132, 4130    |              6/6 |

Of the 36 default-chain calls, Marginalia supplied 30 hits and 18 arrived under five seconds. The six fast failures under 4200 ms returned nothing. Both single-peer controls went 6/6 below five seconds each. This subset emphasizes slow cases and has a different denominator from the virtual matrix.

At 699 ms of Marginalia DNS delay, all six nominal 4999 ms hits missed the target (5031–5060 ms). At 400 ms all six completed in 4742–4756 ms. Any follow-up should measure both lost hits and elapsed time. One candidate is to reserve the shorter Bing allowance for requests where Marginalia has recent success evidence. These cold-start fixtures do not test that policy.

## Method and replay

[Unpaced CSV](marginalia-dns-0.csv) and [paced CSV](marginalia-dns-1500.csv) are virtual-time snapshots verified by the [test](../../src/__tests__/marginalia-dns.test.ts). The test runs the provider registry, guarded URL prevalidation, parser, challenge handling, retry and fallback executor. Each case has fresh health, empty-result and URL-validation caches. DNS and Undici HTTP are simulated before any real connection. Socket behavior, real provider quality and end-to-end MCP latency are outside this measurement.

- DDG gets a valid IPv4 answer after 1200 ms, beyond its 1000 ms precheck. IPv6 returns no addresses immediately throughout. No request is dispatched after a validation failure.
- Bing gets a valid answer after 100 ms for a hit or two clean empties, no addresses after 250 ms for unresolved, or a valid answer after 3000 ms for slow. Clean empties exercise the actual 250 ms retry delay and origin reuse.
- Marginalia DNS takes 100 ms for direct, empty and challenge, 400 ms for wait, 900 ms for late and 1200 ms for timeout. Wait and late serve a one-second wait page followed by a hit. Challenge repeats the wait page. Each HTTP response takes 100 ms and each hit includes one item.
- Pacing is independently executed at 0 and 1500 ms before subsequent providers. In the slow Bing case the paced first-fetch limit falls to 2000 ms. Two extra pacing intervals put the chain at 6000 ms before Marginalia even starts. Subtracting pacing from that execution would not reproduce the unpaced budget.

Run `npm test -- marginalia-dns` for the deterministic matrix and boundaries. The two snapshots per run exclude the three boundary probes.

For the optional native timing check, run these commands in a fresh PowerShell session. The first command after setup selects native cases alone and the second includes the deterministic cases first.

```powershell
$env:MARGINALIA_DNS_NATIVE = "1"
npm test -- marginalia-dns -t "native DNS" --disableConsoleIntercept --silent=false
npm test -- marginalia-dns --disableConsoleIntercept --silent=false
```

Each native-dns log line contains one sample. Exact native times vary with event-loop scheduling. No native latency threshold is asserted in CI.
