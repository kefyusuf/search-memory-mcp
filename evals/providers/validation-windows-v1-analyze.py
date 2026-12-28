"""Offline repeated-window analysis with explicit DNS observation cohorts."""
import importlib.util
import json
import math
import sys
from datetime import datetime
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
PREFIX = "evals/providers/validation-windows-v1"
spec = importlib.util.spec_from_file_location("handoff_analysis", ROOT / "evals/providers/handoff-windows-v1-analyze.py")
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
PHASES = ["urlValidationMs", "dns4Ms", "dns6Ms", "socketLookupMs", "connectAndHeadersMs", "bodyMs", "waitMs", "parseMs"]


def distribution(values):
    values = sorted(values)
    def pct(q):
        return values[math.ceil(len(values) * q) - 1] if values else None
    return dict(observed=len(values), zero=sum(v == 0 for v in values), p50Ms=pct(.5), p95Ms=pct(.95), maxMs=pct(1))


def phase_summary(attempts):
    result = {}
    for provider in ["duckduckgo", "marginalia", "bing"]:
        rows = [a for a in attempts if a["provider"] == provider and a.get("phaseTimings", {}).get("transportAttempts", 0)]
        groups = {k: [] for k in ["dnsObserved", "nearZeroNoDns", "otherNoDns"]}
        observations = []
        for a in rows:
            t = a["phaseTimings"]
            group = "dnsObserved" if "dns4Ms" in t or "dns6Ms" in t else ("nearZeroNoDns" if t.get("urlValidationMs", float("inf")) <= 1 else "otherNoDns")
            groups[group].append(a)
            observations.append({k: a[k] for k in ["window", "queryId", "repetition", "provider", "status", "durationMs", "phaseTimings", "resumed"] if k in a} | dict(cohort=group))
        result[provider] = dict(transportBearingInvocationRecords=len(rows),
                                transportAttempts=sum(a["phaseTimings"]["transportAttempts"] for a in rows),
                                phases={k: distribution([a["phaseTimings"][k] for a in rows if k in a["phaseTimings"]]) for k in PHASES},
                                cohorts={k: dict(records=len(v), phases={phase: distribution([a["phaseTimings"][phase] for a in v if phase in a["phaseTimings"]]) for phase in PHASES}) for k, v in groups.items()},
                                observations=observations)
    return result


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
        windows.append(dict(window=i, startedAt=raw["startedAt"], finishedAt=raw["finishedAt"], network=raw["network"], **base.summarize(r, a, e), phaseSummary=phase_summary(a)))
    starts = [datetime.fromisoformat(w["startedAt"].replace("Z", "+00:00")) for w in windows]
    spacing = [(b - a).total_seconds() for a, b in zip(starts, starts[1:])]
    assert min(spacing) >= 300
    history = []
    for label, files in [("#300 prior DNS-reuse single window", ["evals/providers/validation-reuse-v1.json"]),
                         ("#298 before DNS-reuse three windows", [f"evals/providers/handoff-windows-v1-w{i}.json" for i in [1, 2, 3]])]:
        rr, aa, ee = [], [], []
        for i, f in enumerate(files, 1):
            r, a, e = base.collect(base.read(f), i)
            rr += r
            aa += a
            ee += e
        history.append(dict(label=label, receipts=files, **base.summarize(rr, aa, ee), phaseSummary=phase_summary(aa)))
    report = dict(issue=302, implementationCommit="7e0d8a1b0b8d23eb4653f4ad8a6189d2b8c9bf53", thresholdMs=5000, strictThreshold=True,
                  startSpacingSeconds=spacing, windows=windows, pooled=dict(**base.summarize(rows, attempts, events), phaseSummary=phase_summary(attempts)),
                  runLedger=rows, network={k: sum(w["network"][k] for w in windows) for k in ["requests", "failures", "rejected"]},
                  historicalComparisons=history,
                  limitations="Three clustered same-morning fresh processes on one workstation/network; no exact validation-cache-hit counter, additive overlapping phases, causal estimate, independent-trial confidence or sustained/cross-day/region SLO claim.")
    (ROOT / f"{PREFIX}-summary.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(dict(windows=[dict(window=w["window"], **w["overall"]) for w in windows], pooled=report["pooled"]["overall"], q002=report["pooled"]["q002"]["overall"], spacing=spacing, network=report["network"]), indent=2))


if __name__ == "__main__":
    main()
