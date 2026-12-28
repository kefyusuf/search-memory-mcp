"""Offline single-panel analysis; reuse the unchanged #298 cohort definitions."""
import importlib.util
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
PREFIX = "evals/providers/exhaustion-v1"
spec = importlib.util.spec_from_file_location("handoff_analysis", ROOT / "evals/providers/handoff-windows-v1-analyze.py")
analysis = importlib.util.module_from_spec(spec)
spec.loader.exec_module(analysis)
raw = analysis.read(f"{PREFIX}.json")
assert raw["evidenceVersion"] == 3 and raw["mode"] == "fallback"
assert raw["delayMs"] == 1500 and raw["concurrency"] == 1 and raw["repeats"] == 3
assert raw["network"]["requests"] <= 100 and raw["cost"]["reservedUpperBound"] == 0
assert [(r["repetition"], r["queryId"]) for r in raw["runs"]] == [(rep, f"q{i:03}") for rep in [1, 2, 3] for i in range(1, 11)]
rows, attempts, events = analysis.collect(raw, 1)
phase_groups = {}
for provider in ["bing", "marginalia"]:
    selected = [a for a in attempts if a["provider"] == provider and a.get("phaseTimings", {}).get("transportAttempts", 0)]
    phase_groups[provider] = [dict(queryId=a["queryId"], repetition=a["repetition"], status=a["status"], durationMs=a["durationMs"], phaseTimings=a["phaseTimings"], resumed=bool(a.get("resumed"))) for a in selected]
retry_rows = [a for a in attempts if a["provider"] == "bing" and a.get("phaseTimings", {}).get("emptyRetries", 0)]
summary = dict(retrySummary=dict(starts=sum(a["phaseTimings"]["emptyRetries"] for a in retry_rows), records=len(retry_rows), resultful=sum(a["status"] == "ok" for a in retry_rows), empty=sum(a["status"] == "empty" for a in retry_rows), error=sum(a["status"] == "error" for a in retry_rows), observations=retry_rows), issue=306, current=analysis.summarize(rows, attempts, events), runLedger=rows,
               startedAt=raw["startedAt"], finishedAt=raw["finishedAt"], network=raw["network"],
               phaseObservations=phase_groups,
               historicalComparisons=[dict(label="#304 previous long-wait panel", **analysis.read("evals/providers/long-wait-v1-summary.json")["current"]), dict(label="#302 earlier repeated windows", **analysis.read("evals/providers/validation-windows-v1-summary.json")["pooled"])],
               limitations="One unpaired process/network snapshot. No explicit validation-cache-hit counter, causal or sustained-SLO claim. Historical denominator remains separate.")
(ROOT / f"{PREFIX}-summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
print(json.dumps({k: summary["current"][k] for k in ["overall", "sources", "activation"]}, indent=2))
