# Wider repeated fallback consistency — issue #278

## Conclusion

The wider panel does **not** confirm consistently sub-five-second fallback. All **30/30** observations returned parsed results, but only **20/30 (66.7%)** were both resultful and strictly below 5,000 ms using the original **including-pacing** duration. Pooled p50 was **4,147 ms**, p95 **7,787 ms**, maximum **9,638 ms**. None of the three repetition-level p95 values was below five seconds. Only **4/10 queries** met the threshold in all three repetitions.

The previous [three-query single-DOM snapshot](single-dom-v1.md) remains valid historical evidence, but its 4,499 ms p95 does not generalize to this panel. No observations were discarded, no failed/slow sample was retried to obtain a pass, and no threshold/pacing/routing rule was changed.

## Prespecified panel and execution

The [ten-query panel](wider-repeat-v1.jsonl) was fixed before execution from [queries-p1-04-50.jsonl](queries-p1-04-50.jsonl), one-based rows **1, 11, 14, 21, 22, 34, 35, 44, 45, 50** in that order. Queries are unchanged; omitted source labels were made explicitly `en`, and existing `tr` labels were retained. This gives five English/five Turkish queries and eight intent categories. Intent labels describe panel diversity; the execution strategy remains fixed fallback, not automatic intent routing.

- Tested implementation: `35ce33ed1f893fb5d6adc83f5d14ab8289ee63bd`, after #277 merged. Windows x64 / Node 24.22.0.
- UTC interval: **2026-12-27 10:47:56.651–10:50:11.636**. Local date: 2026-12-27.
- One invocation, ten queries, **three repetitions**, same order, one shared health tracker. No process/tracker reset between repetitions, no result cache or model loading; no OS/DNS/TLS cold-state claim.
- Existing default order `duckduckgo,marginalia,bing`, concurrency **one**, **1,500 ms** pacing, maximum **100 HTTP requests**. Actual **69/100**, no budget rejection or network failure. No paid API or challenge/identity bypass; API-request cost ceiling USD 0, excluding host/network costs.
- Offline verification completed before the live invocation. No project tests ran concurrently with the live interval; this is still a shared workstation, not a dedicated-host experiment.

Exact evidence: [raw version-2 receipt](wider-repeat-v1-fallback.json), [derived summary](wider-repeat-v1-summary.json), [selection/code/artifact provenance](wider-repeat-v1-provenance.json). Provenance records source/panel hashes, preselected row IDs, executed commit, receipt/summary hashes and supplemental core-module identities captured after execution from the unchanged build. Resolved locale/header/source, code/corpus identity, budgets and duration-component sums were checked. Derived counts/percentiles were independently recomputed in Python and Node. Raw query/result text, destination URLs, response tokens, authorization headers and personal paths are not added to receipts; query text appears only in the versioned public corpus.

## Repetition and query consistency

| Repetition | Resultful | Resultful and <5 s, all observations | Full p50 ms | Full p95 / max ms | Excluding-pacing p95 ms |
| ---------- | --------- | ------------------------------------ | ----------- | ----------------- | ----------------------- |
| 1          | 10/10     | 8/10 (80%)                           | 3,864       | 5,662             | 2,675                   |
| 2          | 10/10     | 7/10 (70%)                           | 4,258       | 5,570             | 3,759                   |
| 3          | 10/10     | 5/10 (50%)                           | 4,117       | 9,638             | 6,605                   |
| Pooled     | 30/30     | **20/30 (66.7%)**                    | **4,147**   | **7,787 / 9,638** | **6,275**               |

This sequence is descriptive, not a statistically established worsening trend. The three repeats share process state, provider conditions, order and a short time window; they are not independent days or an IID sample. No confidence/forecast/uptime/relevance SLA is inferred.

| Query ID | Source row | Category     | Language | Under 5 s / 3 | Full median ms | Full maximum ms |
| -------- | ---------- | ------------ | -------- | ------------- | -------------- | --------------- |
| q001     | 1          | technical    | en       | 3/3           | 3,446          | 4,188           |
| q002     | 11         | technical    | tr       | 1/3           | 5,570          | 5,682           |
| q003     | 14         | news         | en       | 3/3           | 4,117          | 4,617           |
| q004     | 21         | news         | tr       | 3/3           | 3,299          | 3,674           |
| q005     | 22         | research     | en       | 3/3           | 3,078          | 3,864           |
| q006     | 34         | commercial   | tr       | 1/3           | 5,389          | 5,662           |
| q007     | 35         | shopping     | en       | 2/3           | 3,780          | 5,273           |
| q008     | 44         | local        | tr       | 0/3           | 5,364          | 5,915           |
| q009     | 45         | navigational | en       | 2/3           | 4,147          | 7,787           |
| q010     | 50         | general      | tr       | 2/3           | 4,258          | 9,638           |

English-labeled cases met the threshold **13/15 (86.7%)**, Turkish-labeled cases **7/15 (46.7%)**. These groups contain different queries/categories and fallback outcomes, so this is not a controlled language/locale penalty estimate. All thirty request-locale records were explicitly fixture-resolved; upstream region, response language, correctness and relevance were not graded.

## Provider effects and the slow tail

DDG recorded **two challenge errors and 28 local backoff skips**. The second actual invocation was repetition 3/q010 at 10:50:03.519 UTC, after the existing initial cooldown had elapsed; it was not induced by a tracker restart. Both invocations remained challenged. The legacy summary's zero p50 includes skipped admissions and is not zero upstream latency.

Marginalia produced **21 resultful and nine empty outcomes**. Bing recovered all **nine** fallbacks with results. No logical run was error-free because every run encountered a DDG challenge or skip; all thirty outcomes are `recovered-error`. There are 69 attempt records, but **41 dispatched provider invocations** and **69 actual HTTP requests**; the equal record/request totals are coincidental because skips and extra guarded hops are different units.

Seven of ten slow observations followed Marginalia empty results before Bing, with roughly three seconds of configured benchmark pacing. The other slow cases included a 3,759 ms Marginalia invocation, a **6,276 ms** Marginalia invocation on repetition 3/q009, and the final q010 combining a **2,595 ms** DDG post-cooldown challenge with **4,010 ms** Marginalia work. Provider durations include parsing, network and provider-internal waits; those components were not separately traced. These observations identify a long-tail investigation surface without proving a specific server/network cause.

Pooled p95 **excluding measured benchmark pacing** was 6,275 ms; two observations exceeded five seconds even on that secondary metric. Therefore the wider slow tail is not solely the explicit pacing. The including-pacing threshold is still the primary objective; the secondary metric is not substituted to declare success. Percentiles from different components/queries must not be added.

Next work suggested by the evidence is to instrument/bound long provider paths and post-cooldown probe impact while preserving results, provider policy and configured preferences. This report does not silently reorder providers, suppress legitimate empties or shorten upstream wait instructions to improve the score.

## Definitions and reproduction

Primary numerator: `resultCount > 0 && durationMs < 5000`. Denominator: **all thirty planned logical observations**, including empty/error outcomes. Values equal to 5,000 ms fail the strict-under threshold. All runs happened to be resultful here, so unconditional and resultful-conditional rates coincide; this is not survivor filtering. Percentiles use nearest rank `ceil(n*p)` and are null for an empty group. No statistical interpolation or production gate is added.

```powershell
npm run build
$env:SEARCH_PROVIDERS = 'duckduckgo,marginalia,bing'
npm run benchmark:providers -- --live --max-requests 100 --concurrency 1 --limit 10 --repeats 3 --delay 1500 --mode fallback --json new-wider-repeat.json evals/providers/wider-repeat-v1.jsonl
```

This command is explicit/outside CI, uses a fresh output file and preserves one tracker across all three repetitions. A new invocation may differ; the exact observation above is retained. Existing request/cost/privacy/security requirements remain in [README.md](README.md). Full core tests were not rerun locally for this evidence-only increment; build, 41 focused tests, sixteen qualification checks and artifact/analysis validation passed, with existing full CI retained.

For independent primary-count and percentile reproduction from the receipt:

```javascript
import { readFileSync } from "node:fs";
const rows = JSON.parse(readFileSync("evals/providers/wider-repeat-v1-fallback.json", "utf8")).runs;
const p95 = (values) => (values.length ? values.toSorted((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] : null);
for (const repetition of [null, 1, 2, 3]) {
  const group = rows.filter((row) => repetition === null || row.repetition === repetition);
  const resultful = group.filter((row) => row.resultCount > 0);
  const goodFast = resultful.filter((row) => row.durationMs < 5000);
  console.log({
    repetition,
    observations: group.length,
    resultful: resultful.length,
    resultfulUnder5s: goodFast.length,
    rate: goodFast.length / group.length,
    allRunP95Ms: p95(group.map((row) => row.durationMs)),
  });
}
```
