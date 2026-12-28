"""Offline repeated retry/source/latency accounting; no network access."""
import importlib.util
import json
import math
import sys
from datetime import datetime
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
PREFIX = "evals/providers/retry-windows-v1"


def module(name, file):
    spec = importlib.util.spec_from_file_location(name, ROOT / file)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


base = module("handoff_analysis", "evals/providers/handoff-windows-v1-analyze.py")
phases = module("phase_analysis", "evals/providers/validation-windows-v1-analyze.py")


def retry_summary(rows, attempts):
    events, zero_empty, keys = [], [], set()
    def key(a):
        return a["window"], a["queryId"], a["repetition"]
    for a in [x for x in attempts if x["provider"] == "bing"]:
        t = a.get("phaseTimings", {})
        n = t.get("emptyRetries", 0)
        assert isinstance(n, (int, float)) and not isinstance(n, bool) and math.isfinite(n) and n == int(n) and 0 <= n <= 1
        if not n:
            if a["status"] == "empty":
                zero_empty.append({k: a[k] for k in ["window", "queryId", "repetition", "durationMs"]})
            continue
        row = next(r for r in rows if key(r) == key(a))
        assert key(a) not in keys and a["status"] in ["ok", "empty", "error"]
        keys.add(key(a))
        recovered = a["status"] == "ok" and a["resultCount"] > 0
        events.append(dict(window=a["window"], queryId=a["queryId"], repetition=a["repetition"],
                           startedAt=a.get("startedAt"), observedAt=a.get("finishedAt"), retryStarts=int(n),
                           transportAttempts=t.get("transportAttempts", 0), waitPhaseMs=t.get("waitMs"),
                           providerStatus=a["status"], providerResultCount=a["resultCount"], providerDurationMs=a["durationMs"],
                           selectedSource=row["source"], searchOutcome=row.get("outcome"), runResultCount=row["resultCount"],
                           runDurationMs=row["durationMs"], providerRecovered=recovered,
                           selectedBingWin=recovered and row["source"] == "bing" and row["resultCount"] > 0,
                           downstreamRecovered=a["status"] != "ok" and row["resultCount"] > 0,
                           resultfulUnder5s=row["resultCount"] > 0 and row["durationMs"] < 5000, phaseTimings=t))
    return dict(starts=sum(e["retryStarts"] for e in events), invocationRecords=len(events),
                providerRecovered=sum(e["providerRecovered"] for e in events), selectedBingWins=sum(e["selectedBingWin"] for e in events),
                stillEmpty=sum(e["providerStatus"] == "empty" for e in events), retryErrors=sum(e["providerStatus"] == "error" for e in events),
                downstreamRecovered=sum(e["downstreamRecovered"] for e in events), resultfulUnder5sAfterRetry=sum(e["resultfulUnder5s"] for e in events),
                zeroRetryCleanEmpty=zero_empty, withRetry=base.stats([r for r in rows if key(r) in keys]),
                withoutRetry=base.stats([r for r in rows if key(r) not in keys]), events=events)


def block(rows, attempts, events, available=True):
    return dict(**base.summarize(rows, attempts, events), phaseSummary=phases.phase_summary(attempts),
                retryTelemetryAvailable=available, retrySummary=retry_summary(rows, attempts) if available else None)


def main():
    rows, attempts, events, windows = [], [], [], []
    for i in [1, 2, 3]:
        raw = base.read(f"{PREFIX}-w{i}.json")
        assert raw["evidenceVersion"] == 3 and raw["mode"] == "fallback"
        assert raw["delayMs"] == 1500 and raw["repeats"] == 3 and raw["concurrency"] == 1
        assert raw["network"]["requests"] <= 100 and raw["cost"]["reservedUpperBound"] == 0
        assert [(r["repetition"], r["queryId"]) for r in raw["runs"]] == [(rep, f"q{q:03}") for rep in [1, 2, 3] for q in range(1, 11)]
        for run in raw["runs"]:
            assert run["durationMs"] == run["pacingMs"] + run["durationMsExcludingPacing"]
            assert run["locale"]["source"] == "fixture" and run["locale"]["language"] == ("en" if int(run["queryId"][1:]) % 2 else "tr")
        r, a, e = base.collect(raw, i)
        rows += r
        attempts += a
        events += e
        windows.append(dict(window=i, startedAt=raw["startedAt"], finishedAt=raw["finishedAt"], network=raw["network"], **block(r, a, e)))
    starts = [datetime.fromisoformat(w["startedAt"].replace("Z", "+00:00")) for w in windows]
    spacing = [(b-a).total_seconds() for a, b in zip(starts, starts[1:])]
    assert min(spacing) >= 300
    history = []
    for label, file, available in [("#306 previous post-retry panel", "evals/providers/exhaustion-v1.json", True),
                                   ("#304 previous pre-retry adverse panel", "evals/providers/long-wait-v1.json", False)]:
        r, a, e = base.collect(base.read(file), 1)
        history.append(dict(label=label, receipts=[file], **block(r, a, e, available)))
    report = dict(issue=308, implementationCommit="a623d7c0a9662da66fb97fd594f8631a493cc020", thresholdMs=5000, strictThreshold=True,
                  startSpacingSeconds=spacing, windows=windows, pooled=block(rows, attempts, events), runLedger=rows,
                  network={k: sum(w["network"][k] for w in windows) for k in ["requests", "failures", "rejected"]}, historicalComparisons=history,
                  limitations="Clustered single-day/single-workstation/network windows. Counter observation is not exact retry/initial-empty wire timing. No forced exposure, unexecuted-source counterfactual, global causal gain, relevance equivalence, independent-trial confidence or sustained/cross-day SLO claim.")
    (ROOT/f"{PREFIX}-summary.json").write_text(json.dumps(report, indent=2)+"\n", encoding="utf-8")
    print(json.dumps(dict(windows=[dict(window=w["window"], **w["overall"], retries=w["retrySummary"]["starts"]) for w in windows],
                         pooled=report["pooled"]["overall"], retryStarts=report["pooled"]["retrySummary"]["starts"], network=report["network"], spacing=spacing), indent=2))


if __name__ == "__main__":
    main()
