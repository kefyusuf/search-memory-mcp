# Marginalia deadline and deferred recovery — issue #280

## Policy and tradeoffs

Marginalia now has one **2,500 ms** budget covering initial transport, response body, an optional server-requested wait, continuation transport and parsing. The deadline aborts in-flight fetch/body/wait work. Synchronous DOM parsing cannot be preempted by a JavaScript timer; elapsed time is checked before returning results. This is a cooperative deadline, not a hard real-time guarantee. A wait that cannot fit is abandoned; the client never shortens the requested wait to send a continuation early. The provider reports a fixed budget error and normal fallback proceeds. Client cancellation remains cancellation and does not penalize provider health.

This deliberately trades some slow Marginalia results for the next configured provider. Marginalia-only and aggregate configurations also receive the deadline, so slow independent-index results can be lost even when another index returns results. A timeout is reported as an error, never relabeled empty or successful. Existing health accounting can open Marginalia's circuit after repeated failures.

Fallback preserves configured order within two groups: providers outside half-open recovery first, then half-open probes. Open providers still report a local backoff skip; closed providers keep their order. A provider whose cooldown has expired therefore does not delay a healthy result solely to probe recovery. If alternatives are empty or fail (including domain-filter rejection), the deferred probe is still tried under the existing single-probe admission rule. Aggregate participation is unchanged. Successful alternatives may defer recovery indefinitely; this introduces no background traffic or extra request. No preference override applies to closed providers, and no block/cooldown is bypassed.

## Prespecified live comparison

Use the unchanged [wider-repeat-v1 panel](wider-repeat-v1.jsonl), ten queries, three repeats, one process/shared tracker, default configured providers `duckduckgo,marginalia,bing`, concurrency one, 1,500 ms pacing, maximum 100 actual HTTP requests, and no paid API. Run once after offline verification, with no project checks running concurrently. Retain every observation, including errors and slow runs. Compare resultfulness, strict resultful-and-under-5,000-ms counts, full/excluding-pacing p95, provider attempts and actual network usage to [the prior snapshot](wider-repeat-v1.md). Upstream conditions differ between snapshots; changes cannot all be causally attributed to code.

The prior snapshot is 30/30 resultful, 20/30 under five seconds including pacing, full p95 7,787 ms and maximum 9,638 ms. This change targets two measured tails; it does not remove the 3 seconds of intentional pacing when an empty Marginalia response requires Bing, and it does not promise a five-second SLA.

## First invocation: deadline gap found and retained

Commit `562bf78b99f9f8482c912cc8ba34d7b71365d0b7`, UTC 2026-12-27 12:51:43.281–12:54:40.313: [complete first receipt](latency-budget-v1-fallback.json), [derived first summary](latency-budget-v1-summary.json), [first provenance](latency-budget-v1-provenance.json).

Results were **26/30 resultful**, **23/30 resultful and under five seconds**. Across **all** observations, full p95 was **38,185 ms**, maximum **38,784 ms**; the resultful-only p95 was **9,371 ms** (excluding pacing 7,859 ms). Repetitions had resultful counts 8/10, 10/10, 8/10 and resultful-under-five counts 5/10, 10/10, 8/10. HTTP **39/100**, eight network failures, no rejection, peak concurrency one. Bing had two errors and two empty results; DDG had three ordinary errors and one challenge. Marginalia made five calls, one resultful and four errors, with a maximum **10,144 ms**. The higher fast-result count is insufficient to claim success given lost resultfulness and much worse tails.

This exposed a missing cancellation boundary: `guardedHttpFetch` awaited asynchronous URL/DNS prevalidation before Undici received the signal. An expired provider timer could not release that wait. The follow-up fix makes guarded prevalidation stop waiting on abort, checks cancellation before validation and before transport, and prevents late DNS completion from dispatching HTTP. It keeps both URL validation and connection-time peer policy. Platform DNS work itself cannot be cancelled individually and may complete in the background; no late HTTP is allowed. Regression tests cover a stalled precheck, late resolution, already-cancelled input, the real Marginalia deadline and release of the sequential request budget.

The first invocation is not discarded or replaced. One second invocation is justified by this observed functional defect, after a new commit and full offline verification, using the same panel and controls. There will be no additional run merely to obtain a favorable result. Subsequent artifacts use `latency-budget-v2` names; these are two snapshots of different implementations, not independent repeats of one final implementation.

## Final implementation: second invocation

Commit `9d5dbf0b8d92ebe3e87d142a8c3d20bbf842159e`, UTC **2026-12-27 12:59:24.990–13:01:11.108**, Windows x64 / Node 24.22.0. No project checks ran concurrently. [Complete final receipt](latency-budget-v2-fallback.json), [derived final summary](latency-budget-v2-summary.json), [final code/panel/artifact provenance](latency-budget-v2-provenance.json). The same prespecified panel, pacing, denominator and nearest-rank percentile definition are retained. Counts, every query/repetition/provider group, duration components, fixture locales and hashes were independently verified in Node and Python.

| Snapshot                                            | Resultful | Resultful and strictly <5 s | Full p50 ms | All-run full p95 ms | Maximum ms | Excluding-pacing p95 ms |
| --------------------------------------------------- | --------- | --------------------------- | ----------- | ------------------- | ---------- | ----------------------- |
| Prior wider panel, #278                             | 30/30     | 20/30 (66.7%)               | 4,147       | 7,787               | 9,638      | 6,275                   |
| First implementation, retained failed qualification | 26/30     | 23/30 (76.7%)               | 1,776       | 38,185              | 38,784     | 34,247                  |
| Final implementation                                | **30/30** | **28/30 (93.3%)**           | **3,225**   | **5,000**           | **5,087**  | **2,071**               |

The first row's resultful-only and all-run p95 coincide; the middle row's resultful-only full p95 is 9,371 ms and excludes four failures. The table deliberately includes all observations. The final row also has no resultless observations, so both p95 denominators coincide. **Exactly 5,000 ms fails the strict under-five threshold.** The final p95 is therefore not below five seconds, and this is not a sustained SLO claim.

| Final repetition | Resultful | Resultful and <5 s | Full p50 ms | Full p95 / maximum ms | Excluding-pacing p95 ms |
| ---------------- | --------- | ------------------ | ----------- | --------------------- | ----------------------- |
| 1                | 10/10     | 8/10               | 3,367       | 5,087                 | 3,090                   |
| 2                | 10/10     | 10/10              | 3,204       | 4,518                 | 1,766                   |
| 3                | 10/10     | 10/10              | 3,012       | 4,493                 | 1,817                   |

Eight of ten queries were under five seconds in every repetition, versus four previously. The two final misses are both in repetition one: **q002 5,000 ms** (3,011 ms pacing; Marginalia empty 1,265 ms then Bing success 725 ms) and **q006 5,087 ms** (3,016 ms pacing; Marginalia empty 1,813 ms then Bing success 258 ms). Small attempt/run clock-rounding differences remain in the original receipt. All query and repetition observations, including these misses, remain versioned.

Final provider behavior: DDG **one challenge call (939 ms), 29 local backoff records**; Marginalia **30 calls, 21 resultful, nine empty, zero errors**, p50 1,316 ms, p95 1,938 ms, maximum 2,151 ms; Bing **nine calls, nine resultful**, p50 243 ms, p95/maximum 725 ms. Actual HTTP **69/100**, zero network failures/rejections, peak concurrency one, paid request ceiling USD 0. The two task invocations together used **108 HTTP requests**, under two independently declared caps of 100, not under one task-wide cap of 100.

### Interpretation and remaining work

The final sample improves consistency and restores 30/30 resultfulness, but cannot establish that the code caused the full difference. Marginalia and Bing were faster upstream; no final Marginalia call hit the deadline, and the 106-second interval ended before the two-minute DDG cooldown expired. Thus this final live snapshot does **not** directly exercise either the deadline or the post-cooldown deferral. Deterministic regressions establish those behaviors, including the real stalled DNS path and budget release. The first failed invocation remains evidence that network conditions and cancellation boundaries matter.

No paid API, identity rotation, challenge bypass, pacing reduction or default closed-provider reorder was used. Relevance and independent-index coverage were not graded; equal parsed-result counts do not prove equal relevance. One process shares health state and upstream conditions; three repeats are not three independent reliability windows.

The remaining misses spend about three seconds in intentional benchmark pacing plus the Marginalia-empty/Bing path. Further work should investigate reducing avoidable sequential work while retaining result coverage and request politeness; simply removing pacing, treating empty failures as fast successes, or selecting only the last two repetitions would misrepresent the objective. No additional live invocation was run to obtain a pass.
