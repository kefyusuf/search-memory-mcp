"""Recompute v3 activation, source and latency evidence without network access."""
import json
import math
from collections import Counter
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PREFIX = "evals/providers/handoff-windows-v1"


def read(file):
    return json.loads((ROOT / file).read_text(encoding="utf-8"))


def stats(rows):
    def pct(key, q):
        values = sorted(row[key] for row in rows)
        return values[math.ceil(len(values) * q) - 1] if values else None
    passed = sum(r["resultCount"] > 0 and r["durationMs"] < 5000 for r in rows)
    return dict(total=len(rows), resultful=sum(r["resultCount"] > 0 for r in rows), resultfulUnder5s=passed,
                rate=passed / len(rows) if rows else None, p50Ms=pct("durationMs", .5),
                p95Ms=pct("durationMs", .95), maxMs=pct("durationMs", 1),
                excludingPacingP95Ms=pct("durationMsExcludingPacing", .95))


def collect(raw, window):
    rows, activations = [], []
    attempts = [dict(window=window, **a) for a in raw["attempts"]]
    for run in raw["runs"]:
        path = [a for a in attempts if (a["queryId"], a["repetition"]) == (run["queryId"], run["repetition"])]
        winners = [a for a in path if a["status"] == "ok"]
        assert len(winners) == (1 if run["resultCount"] else 0)
        if winners:
            assert winners[0]["resultCount"] == run["resultCount"]
        source = winners[0]["provider"] if winners else "none"
        deferred = [a for a in path if a["status"] == "deferred"]
        row = dict(window=window, **run, source=source, handoffCount=len(deferred),
                   continuationRecords=sum(bool(a.get("resumed")) for a in path),
                   attemptPath=[{k: a[k] for k in ["provider", "status", "durationMs", "cachedEmpty", "requestedWaitMs", "resumed", "phase"] if k in a} for a in path])
        rows.append(row)
        for index, a in enumerate(path):
            if a["status"] != "deferred":
                continue
            resumed = [x for x in path[index + 1:] if x["provider"] == a["provider"] and x.get("resumed")]
            peers = [x for x in path[index + 1:] if x["provider"] != a["provider"]]
            activations.append(dict(window=window, queryId=run["queryId"], repetition=run["repetition"],
                                    observedAt=a["finishedAt"], initialSegment=a, requestedWaitMs=a["requestedWaitMs"],
                                    peerOutcomes=peers, resumedRecords=resumed, selectedSource=source,
                                    resultCount=run["resultCount"], runDurationMs=run["durationMs"],
                                    resultfulUnder5s=run["resultCount"] > 0 and run["durationMs"] < 5000))
    return rows, attempts, activations


def sources(rows):
    return dict(winningCalls=dict(sorted(Counter(r["source"] for r in rows).items())),
                returnedItems={name: sum(r["resultCount"] for r in rows if r["source"] == name)
                               for name in sorted({r["source"] for r in rows if r["source"] != "none"})})


def summarize(rows, attempts, activations):
    q002 = [r for r in rows if r["queryId"] == "q002"]
    return dict(overall=stats(rows), sources=sources(rows),
                byQuery=[dict(queryId=f"q{i:03}", **stats([r for r in rows if r["queryId"] == f"q{i:03}"]),
                              sources=sources([r for r in rows if r["queryId"] == f"q{i:03}"])) for i in range(1, 11)],
                byRepetition=[dict(repetition=i, **stats([r for r in rows if r["repetition"] == i])) for i in [1, 2, 3]],
                firstRepetition=stats([r for r in rows if r["repetition"] == 1]),
                laterRepetitions=stats([r for r in rows if r["repetition"] > 1]),
                q002=dict(overall=stats(q002), firstUse=stats([r for r in q002 if r["repetition"] == 1]),
                          repeats=stats([r for r in q002 if r["repetition"] > 1]),
                          withHandoff=stats([r for r in q002 if r["handoffCount"]]),
                          withoutHandoff=stats([r for r in q002 if not r["handoffCount"]]), observations=q002),
                activation=dict(deferredRecords=len(activations), runsWithHandoff=sum(bool(r["handoffCount"]) for r in rows),
                                resumedRecords=sum(bool(a.get("resumed")) for a in attempts),
                                resumedExecutionSegments=sum(bool(a.get("resumed")) and a["status"] != "backoff" and not a.get("cachedEmpty") for a in attempts),
                                requestedWaitHistogram=dict(sorted(Counter(str(a["requestedWaitMs"]) for a in activations).items())),
                                byQuery=dict(sorted(Counter(a["queryId"] for a in activations).items()))),
                providers={name: dict(records=len(a := [x for x in attempts if x["provider"] == name]),
                                     logicalInvocations=sum(x["status"] != "backoff" and not x.get("cachedEmpty") and not x.get("resumed") for x in a),
                                     resumedRecords=sum(bool(x.get("resumed")) for x in a),
                                     resumedExecutionSegments=sum(bool(x.get("resumed")) and x["status"] != "backoff" and not x.get("cachedEmpty") for x in a),
                                     transportAttempts=sum(x.get("phaseTimings", {}).get("transportAttempts", 0) for x in a),
                                     cachedEmpty=sum(bool(x.get("cachedEmpty")) for x in a),
                                     **{s: sum(x["status"] == s for x in a) for s in ["ok", "empty", "error", "backoff", "deferred"]})
                           for name in ["duckduckgo", "marginalia", "bing"]},
                activationEvents=activations,
                adverseObservations=[dict(**r, attempts=[a for a in attempts if (a["window"], a["queryId"], a["repetition"]) == (r["window"], r["queryId"], r["repetition"])])
                                     for r in rows if not r["resultCount"] or r["durationMs"] >= 5000])


def main():
    all_rows, all_attempts, all_activations, windows = [], [], [], []
    for i in [1, 2, 3]:
        raw = read(f"{PREFIX}-w{i}.json")
        assert raw["evidenceVersion"] == 3 and raw["mode"] == "fallback"
        assert raw["delayMs"] == 1500 and raw["repeats"] == 3 and raw["concurrency"] == 1
        assert raw["network"]["requests"] <= 100 and raw["cost"]["reservedUpperBound"] == 0
        assert [(r["repetition"], r["queryId"]) for r in raw["runs"]] == [(rep, f"q{q:03}") for rep in [1, 2, 3] for q in range(1, 11)]
        for r in raw["runs"]:
            assert r["durationMs"] == r["pacingMs"] + r["durationMsExcludingPacing"]
            assert r["locale"]["source"] == "fixture" and r["locale"]["language"] == ("en" if int(r["queryId"][1:]) % 2 else "tr")
        rows, attempts, acts = collect(raw, i)
        all_rows += rows
        all_attempts += attempts
        all_activations += acts
        windows.append(dict(window=i, startedAt=raw["startedAt"], finishedAt=raw["finishedAt"], network=raw["network"], **summarize(rows, attempts, acts)))
    starts = [datetime.fromisoformat(w["startedAt"].replace("Z", "+00:00")) for w in windows]
    spacing = [(b - a).total_seconds() for a, b in zip(starts, starts[1:])]
    assert min(spacing) >= 300
    history = []
    for label, files in [("#296 prior v3 single window", ["evals/providers/wait-handoff-v1.json"]),
                         ("#294 pre-handoff transport window", ["evals/providers/idle-reuse-v1.json"]),
                         ("#292 pre-handoff repeated windows", [f"evals/providers/source-windows-v1-w{i}.json" for i in [1, 2, 3]])]:
        rows, attempts, acts = [], [], []
        for i, file in enumerate(files, 1):
            r, a, e = collect(read(file), i)
            rows += r
            attempts += a
            acts += e
        history.append(dict(label=label, receipts=files, **summarize(rows, attempts, acts)))
    report = dict(issue=298, implementationCommit="c9730b02211d2e6638132fd2e710dca55b5bed9f",
                  thresholdMs=5000, strictThreshold=True, startSpacingSeconds=spacing,
                  windows=windows, pooled=summarize(all_rows, all_attempts, all_activations), runLedger=all_rows,
                  network={k: sum(w["network"][k] for w in windows) for k in ["requests", "failures", "rejected"]},
                  historicalComparisons=history,
                  limitations="Clustered same-morning single-workstation observations. Event timestamps are not exact parser/wire timestamps. No forced activation, causal comparison, relevance equivalence, sustained SLO or independent-trial confidence interval.")
    (ROOT / f"{PREFIX}-summary.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(dict(windows=[dict(window=w["window"], **w["overall"], activation=w["activation"]) for w in windows],
                         pooled=report["pooled"]["overall"], q002=report["pooled"]["q002"]["overall"],
                         activation=report["pooled"]["activation"], network=report["network"], spacing=spacing), indent=2))


if __name__ == "__main__":
    main()
