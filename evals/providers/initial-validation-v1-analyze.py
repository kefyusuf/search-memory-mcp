"""Deterministic descriptive reduction; no provider requests or inferred timeout causes."""
import collections
import hashlib
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent


def summarize(report):
    runs = report["runs"]
    attempts = report["attempts"]
    assert len(runs) == 30
    assert {(r["queryId"], r["repetition"]) for r in runs} == {
        (f"q{i:03}", n) for i in range(1, 11) for n in range(1, 4)
    }
    assert report["mode"] == "fallback" and report["concurrency"] == 1
    assert report["delayMs"] == 1500 and report["network"]["requests"] <= 100
    assert report["network"]["rejected"] == 0
    assert report["cost"]["observedRequestCostUpperBound"] == 0

    def metrics(rows):
        values = sorted(r["durationMs"] for r in rows)
        return dict(total=len(rows), resultful=sum(r["resultCount"] > 0 for r in rows),
                    resultfulUnder5s=sum(r["resultCount"] > 0 and r["durationMs"] < 5000 for r in rows),
                    p50Ms=values[math.ceil(len(values) * .5) - 1],
                    p95Ms=values[math.ceil(len(values) * .95) - 1], maxMs=max(values))

    ledger = []
    for r in runs:
        peers = [a for a in attempts if (a["queryId"], a["repetition"]) == (r["queryId"], r["repetition"])]
        selected = next((a["provider"] for a in reversed(peers) if a["status"] == "ok" and a["resultCount"] > 0), "none")
        ledger.append({**r, "source": selected, "attempts": peers})
    return dict(startedAt=report["startedAt"], finishedAt=report["finishedAt"],
                overall=metrics(runs), first=metrics([r for r in runs if r["repetition"] == 1]),
                later=metrics([r for r in runs if r["repetition"] > 1]),
                q002=metrics([r for r in runs if r["queryId"] == "q002"]),
                sources=dict(collections.Counter(r["source"] for r in ledger)),
                providerStatuses={p: dict(collections.Counter(a["status"] for a in attempts if a["provider"] == p))
                                  for p in ["duckduckgo", "marginalia", "bing"]},
                retryStarts=sum(a.get("phaseTimings", {}).get("emptyRetries", 0) for a in attempts),
                network=report["network"], ledger=ledger)


if __name__ == "__main__":
    raw = json.loads((HERE / "initial-validation-v1-live.json").read_text())
    frozen = json.loads((ROOT / ".cache/310/frozen.json").read_text())
    for file, digest in frozen.items():
        assert hashlib.sha256((ROOT / file).read_bytes()).hexdigest() == digest, file
    for file, digest in raw["implementation"].items():
        assert frozen[file] == digest, file
    assert raw["corpus"]["sha256"] == frozen["evals/providers/wider-repeat-v1.jsonl"]
    output = {"current": summarize(raw), "historical": {
        f"retryWindow{n}": summarize(json.loads((HERE / f"retry-windows-v1-w{n}.json").read_text()))
        for n in range(1, 4)
    }}
    (HERE / "initial-validation-v1-summary.json").write_text(json.dumps(output, indent=2) + "\n")
    evidence = {"implementationCommit": "c7553cf093f1ec4b6cf4a35668bfebd2573ce6bd", "frozenIdentities": frozen,
                "evidenceHashes": {name: hashlib.sha256((HERE / name).read_bytes()).hexdigest() for name in [
                    "initial-validation-v1.md", "initial-validation-v1-analyze.py",
                    "initial-validation-v1-verify.mjs", "initial-validation-v1-live.json",
                    "retry-windows-v1-w1.json", "retry-windows-v1-w2.json", "retry-windows-v1-w3.json",
                ]}}
    (HERE / "initial-validation-v1-provenance.json").write_text(json.dumps(evidence, indent=2) + "\n")
    print(json.dumps({key: value for key, value in output["current"].items() if key != "ledger"}, indent=2))
