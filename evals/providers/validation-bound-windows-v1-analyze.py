"""Offline reduction of exact timer counters and all retained fallback outcomes."""
import collections
import hashlib
import importlib.util
import json
import math
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
spec = importlib.util.spec_from_file_location("initial_validation", HERE / "initial-validation-v1-analyze.py")
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)


def metrics(rows):
    values = sorted(r["durationMs"] for r in rows)
    return dict(total=len(rows), resultful=sum(r["resultCount"] > 0 for r in rows),
                resultfulUnder5s=sum(r["resultCount"] > 0 and r["durationMs"] < 5000 for r in rows),
                p50Ms=values[math.ceil(len(values) * .5) - 1] if values else None,
                p95Ms=values[math.ceil(len(values) * .95) - 1] if values else None,
                maxMs=max(values) if values else None)


def reduce_ledger(ledger, instrumented):
    attempts = [{**a, "window": r["window"]} for r in ledger for a in r["attempts"]]
    events = []
    if instrumented:
        for a in attempts:
            count = a.get("phaseTimings", {}).get("validationTimeouts", 0)
            assert type(count) is int and 0 <= count <= 1
            if not count:
                continue
            assert a["provider"] in ("duckduckgo", "marginalia") and a["status"] == "error"
            r = next(r for r in ledger if (r["window"], r["queryId"], r["repetition"]) == (a["window"], a["queryId"], a["repetition"]))
            events.append(dict(window=a["window"], queryId=a["queryId"], repetition=a["repetition"],
                               provider=a["provider"], startedAt=a["startedAt"], observedAt=a["finishedAt"],
                               durationMs=a["durationMs"], count=count, status=a["status"], phaseTimings=a["phaseTimings"],
                               selectedSource=r["source"], resultCount=r["resultCount"], runDurationMs=r["durationMs"],
                               resultfulUnder5s=r["resultCount"] > 0 and r["durationMs"] < 5000))
    event_keys = {(e["window"], e["queryId"], e["repetition"]) for e in events}
    exposed = [r for r in ledger if (r["window"], r["queryId"], r["repetition"]) in event_keys]
    output = dict(overall=metrics(ledger), first=metrics([r for r in ledger if r["repetition"] == 1]),
                  later=metrics([r for r in ledger if r["repetition"] > 1]),
                  perQuery={q: metrics([r for r in ledger if r["queryId"] == q]) for q in sorted({r["queryId"] for r in ledger})},
                  perLocale={q: metrics([r for r in ledger if r["locale"]["language"] == q]) for q in sorted({r["locale"]["language"] for r in ledger})},
                  sources=dict(collections.Counter(r["source"] for r in ledger)),
                  sourceItems=dict(collections.Counter({p: sum(r["resultCount"] for r in ledger if r["source"] == p) for p in sorted({r["source"] for r in ledger})})),
                  providerStates={p: dict(statuses=dict(collections.Counter(a["status"] for a in attempts if a["provider"] == p)),
                      cachedEmpty=sum(bool(a.get("cachedEmpty")) for a in attempts if a["provider"] == p),
                      resumed=sum(bool(a.get("resumed")) for a in attempts if a["provider"] == p),
                      requestedWaitMs=[a["requestedWaitMs"] for a in attempts if a["provider"] == p and "requestedWaitMs" in a],
                      phaseFields={key: dict(observations=len(values), total=sum(values), maximum=max(values))
                                   for key in sorted({key for a in attempts if a["provider"] == p for key in a.get("phaseTimings", {})})
                                   if (values := [a["phaseTimings"][key] for a in attempts if a["provider"] == p and key in a.get("phaseTimings", {})])})
                                   for p in ("duckduckgo", "marginalia", "bing")},
                  retryStarts=sum(a.get("phaseTimings", {}).get("emptyRetries", 0) for a in attempts),
                  validationTelemetryAvailable=instrumented,
                  validationExposure=dict(timerExpiries=sum(e["count"] for e in events), invocationRecords=len(events),
                      timedEligibleInvocations=sum(a["provider"] in ("duckduckgo", "marginalia") and "urlValidationMs" in a.get("phaseTimings", {}) for a in attempts),
                      affectedRuns=len(exposed), downstreamRecoveredRuns=sum(r["resultCount"] > 0 for r in exposed),
                      withTimeout=metrics(exposed), withoutTimeout=metrics([r for r in ledger if r not in exposed]), events=events) if instrumented else None,
                  adverseRuns=[r for r in ledger if r["resultCount"] == 0 or r["durationMs"] >= 5000],
                  q002Paths=[r for r in ledger if r["queryId"] == "q002"], ledger=ledger)
    return output


def window(raw, label, instrumented=True):
    reduced = base.summarize(raw)
    assert raw["corpus"]["queryCount"] == 10
    assert raw["repeats"] == 3 and raw["maxAttempts"] == 100
    assert raw["network"]["peakConcurrency"] <= 1
    ledger = [{**r, "window": label} for r in reduced["ledger"]]
    corpus_locales = [json.loads(line)["locale"] for line in (HERE / "wider-repeat-v1.jsonl").read_text().splitlines() if line.strip()]
    for r in ledger:
        assert r["locale"]["language"] == corpus_locales[int(r["queryId"][1:]) - 1]
    return dict(startedAt=raw["startedAt"], finishedAt=raw["finishedAt"], network=raw["network"], **reduce_ledger(ledger, instrumented))


if __name__ == "__main__":
    raw = [json.loads((HERE / f"validation-bound-windows-v1-w{n}.json").read_text()) for n in (1, 2, 3)]
    windows = [window(r, n) for n, r in enumerate(raw, 1)]
    spacings = [(datetime.fromisoformat(raw[n]["startedAt"]) - datetime.fromisoformat(raw[n-1]["startedAt"])).total_seconds() for n in (1, 2)]
    assert min(spacings) >= 300
    assert all(datetime.fromisoformat(raw[n]["startedAt"]) > datetime.fromisoformat(raw[n-1]["finishedAt"]) for n in (1, 2))
    saved_provenance = HERE / "validation-bound-windows-v1-provenance.json"
    saved = json.loads(saved_provenance.read_text()) if saved_provenance.exists() else {}
    private_freeze = ROOT / ".cache/312/frozen.json"
    frozen = json.loads(private_freeze.read_text()) if private_freeze.exists() else saved["frozenIdentities"]
    for file, digest in frozen.items():
        assert hashlib.sha256((ROOT / file).read_bytes()).hexdigest() == digest, file
    for r in raw:
        for file, digest in r["implementation"].items():
            assert frozen[file] == digest
        assert r["corpus"]["sha256"] == frozen["evals/providers/wider-repeat-v1.jsonl"]
    result = dict(windows=windows, pooled=reduce_ledger([r for w in windows for r in w["ledger"]], True),
                  startSpacingsSeconds=spacings,
                  networkTotals={key: sum(w["network"][key] for w in windows) for key in ("requests", "failures", "rejected")},
                  historical={name: window(json.loads((HERE / file).read_text()), name, False) for name, file in [
                      ("initialBoundPanel", "initial-validation-v1-live.json"),
                      *[(f"preBoundWindow{n}", f"retry-windows-v1-w{n}.json") for n in (1, 2, 3)]]})
    (HERE / "validation-bound-windows-v1-summary.json").write_text(json.dumps(result, indent=2) + "\n")
    private_commit = ROOT / ".cache/312/implementation.txt"
    provenance = dict(instrumentationCommit=private_commit.read_text().strip() if private_commit.exists() else saved["instrumentationCommit"],
                      productBase="b1cfa662aa1ef3156336041649c17c2b6d1d3a9b", frozenIdentities=frozen)
    evidence_names = ["README.md", "validation-bound-windows-v1.md", "validation-bound-windows-v1-analyze.py",
                      "validation-bound-windows-v1-test.py", "validation-bound-windows-v1-verify.mjs",
                      "initial-validation-v1-analyze.py", "initial-validation-v1-live.json",
                      *[f"validation-bound-windows-v1-w{n}.json" for n in (1, 2, 3)],
                      *[f"retry-windows-v1-w{n}.json" for n in (1, 2, 3)]]
    provenance["evidenceHashes"] = {name: hashlib.sha256((HERE / name).read_bytes()).hexdigest() for name in evidence_names}
    (HERE / "validation-bound-windows-v1-provenance.json").write_text(json.dumps(provenance, indent=2) + "\n")
    print(json.dumps(dict(pooled={k:v for k,v in result["pooled"].items() if k not in ("ledger","adverseRuns","q002Paths","providerStates","perQuery","perLocale")}, networkTotals=result["networkTotals"], spacings=spacings), indent=2))
