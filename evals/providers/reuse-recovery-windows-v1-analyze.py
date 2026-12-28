"""Offline exact-counter cohorts and all-outcome reduction; no provider requests."""
import hashlib
import importlib.util
import json
import sys
from datetime import datetime
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def module(name, file):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


base = module("bound_windows", "validation-bound-windows-v1-analyze.py")
phase = module("bing_recovery", "bing-recovery-v1-analyze.py")
COUNTERS = ("validationReuseHits", "extendedValidationReuseHits", "recoveryTripsAvoided")


def counters(ledger, available):
    if not available:
        return None
    events = []
    by_provider = {p: {k: 0 for k in COUNTERS} for p in ("duckduckgo", "marginalia", "bing")}
    for r in ledger:
        for a in r["attempts"]:
            timing = a.get("phaseTimings", {})
            counts = {key: timing.get(key, 0) for key in COUNTERS}
            assert all(type(value) is int and 0 <= value <= 2**53-1 for value in counts.values())
            assert counts["extendedValidationReuseHits"] <= counts["validationReuseHits"] <= timing.get("transportAttempts", 0)
            assert counts["recoveryTripsAvoided"] <= 1
            if counts["recoveryTripsAvoided"]:
                assert a["status"] == "ok" and a["resultCount"] > 0
            for key, value in counts.items():
                by_provider[a["provider"]][key] += value
            if any(counts.values()):
                events.append(dict(window=r["window"], queryId=r["queryId"], repetition=r["repetition"],
                                   provider=a["provider"], startedAt=a["startedAt"], observedAt=a["finishedAt"],
                                   durationMs=a["durationMs"], status=a["status"], resultCount=a["resultCount"],
                                   counts=counts, phaseTimings=timing, selectedSource=r["source"],
                                   runResultCount=r["resultCount"], runDurationMs=r["durationMs"],
                                   resultfulUnder5s=r["resultCount"] > 0 and r["durationMs"] < 5000))
    def cohort(key):
        keys = {(e["window"], e["queryId"], e["repetition"]) for e in events if e["provider"] == "bing" and e["counts"][key] > 0}
        return base.metrics([r for r in ledger if (r["window"], r["queryId"], r["repetition"]) in keys])
    return dict(totals={k: sum(p[k] for p in by_provider.values()) for k in COUNTERS}, byProvider=by_provider,
                bingCohorts={key: cohort(key) for key in COUNTERS}, events=events)


def window(raw, label, available=True):
    assert raw["mode"] == "fallback" and raw["concurrency"] == 1 and raw["delayMs"] == 1500
    assert raw["repeats"] == 3 and raw["maxAttempts"] == 100 and len(raw["runs"]) == 30
    assert raw["network"]["requests"] <= 100 and raw["network"]["peakConcurrency"] <= 1
    assert raw["cost"]["observedRequestCostUpperBound"] == 0
    assert {(r["queryId"], r["repetition"]) for r in raw["runs"]} == {(f"q{n:03}", rep) for n in range(1, 11) for rep in range(1, 4)}
    locales = [json.loads(line)["locale"] for line in (HERE / "wider-repeat-v1.jsonl").read_text().splitlines() if line.strip()]
    ledger = []
    for r in raw["runs"]:
        assert r["locale"]["language"] == locales[int(r["queryId"][1:])-1]
        attempts = [a for a in raw["attempts"] if (a["queryId"], a["repetition"]) == (r["queryId"], r["repetition"])]
        source = next((a["provider"] for a in reversed(attempts) if a["status"] == "ok" and a["resultCount"] > 0), "none")
        assert (r["resultCount"] > 0) == (source != "none")
        ledger.append({**r, "window": label, "attempts": attempts, "source": source})
    return dict(startedAt=raw["startedAt"], finishedAt=raw["finishedAt"], network=raw["network"],
                **base.reduce_ledger(ledger, True), bingProfile=phase.bing_profile(raw),
                reuseRecoveryTelemetryAvailable=available, reuseRecovery=counters(ledger, available))


def historical(raw, label):
    w = window(raw, label, False)
    return {k: w[k] for k in ("startedAt", "finishedAt", "overall", "first", "later", "sources", "sourceItems", "network", "bingProfile", "reuseRecoveryTelemetryAvailable", "reuseRecovery")}


if __name__ == "__main__":
    raw = [json.loads((HERE / f"reuse-recovery-windows-v1-w{n}.json").read_text()) for n in (1, 2, 3)]
    windows = [window(r, n) for n, r in enumerate(raw, 1)]
    spacings = [(datetime.fromisoformat(raw[n]["startedAt"]) - datetime.fromisoformat(raw[n-1]["startedAt"])).total_seconds() for n in (1, 2)]
    assert min(spacings) >= 300
    assert all(datetime.fromisoformat(raw[n]["startedAt"]) > datetime.fromisoformat(raw[n-1]["finishedAt"]) for n in (1, 2))
    ledger = [r for w in windows for r in w["ledger"]]
    pooled = dict(**base.reduce_ledger(ledger, True), bingProfile=phase.bing_profile(dict(attempts=[a for r in raw for a in r["attempts"]])),
                  reuseRecoveryTelemetryAvailable=True, reuseRecovery=counters(ledger, True))
    output = dict(windows=windows, pooled=pooled, startSpacingsSeconds=spacings,
                  networkTotals={key: sum(r["network"][key] for r in raw) for key in ("requests", "failures", "rejected")},
                  historical={label: historical(json.loads((HERE / file).read_text()), label) for label, file in [
                      ("postFixPanel", "bing-recovery-v1-live.json"), *[(f"preFixWindow{n}", f"validation-bound-windows-v1-w{n}.json") for n in (1, 2, 3)]]})
    saved_path = HERE / "reuse-recovery-windows-v1-provenance.json"
    saved = json.loads(saved_path.read_text()) if saved_path.exists() else {}
    private = ROOT / ".cache/316"
    frozen = json.loads((private / "frozen.json").read_text()) if (private / "frozen.json").exists() else saved["frozenIdentities"]
    for file, digest in frozen.items():
        assert hashlib.sha256((ROOT / file).read_bytes()).hexdigest() == digest, file
    for r in raw:
        assert r["corpus"]["sha256"] == frozen["evals/providers/wider-repeat-v1.jsonl"]
        for file, digest in r["implementation"].items():
            assert frozen[file] == digest
    (HERE / "reuse-recovery-windows-v1-summary.json").write_text(json.dumps(output, indent=2) + "\n")
    provenance = dict(instrumentationCommit=(private / "implementation.txt").read_text().strip() if (private / "implementation.txt").exists() else saved["instrumentationCommit"],
                      productBase="3e51ac9137a12e0aec9366721f9f9438f02d4b0a", frozenIdentities=frozen)
    names = ["README.md", "reuse-recovery-windows-v1.md", "reuse-recovery-windows-v1-analyze.py", "reuse-recovery-windows-v1-test.py", "reuse-recovery-windows-v1-verify.mjs",
             "bing-recovery-v1-analyze.py", "validation-bound-windows-v1-analyze.py", "initial-validation-v1-analyze.py", "bing-recovery-v1-live.json",
             *[f"reuse-recovery-windows-v1-w{n}.json" for n in (1, 2, 3)], *[f"validation-bound-windows-v1-w{n}.json" for n in (1, 2, 3)]]
    provenance["evidenceHashes"] = {file: hashlib.sha256((HERE / file).read_bytes()).hexdigest() for file in names}
    saved_path.write_text(json.dumps(provenance, indent=2) + "\n")
    print(json.dumps(dict(overall=pooled["overall"], sources=pooled["sources"], counters=pooled["reuseRecovery"]["totals"], spacings=spacings, network=output["networkTotals"]), indent=2))
