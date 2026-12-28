"""Offline all-outcome route/path and headroom reduction; no provider requests."""
import hashlib
import importlib.util
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
spec = importlib.util.spec_from_file_location("reuse_windows", HERE / "reuse-recovery-windows-v1-analyze.py")
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)


def route_summary(ledger):
    rows = []
    for r in ledger:
        path = [a["provider"] for a in r["attempts"]]
        bing = path.index("bing") if "bing" in path else None
        marginalia = path.index("marginalia") if "marginalia" in path else None
        bing_first = bing is not None and (marginalia is None or bing < marginalia)
        backoff = any(a["provider"] == "duckduckgo" and a["status"] == "backoff" for a in r["attempts"])
        rows.append(dict(window=r["window"], queryId=r["queryId"], repetition=r["repetition"], path=path,
                         bingBeforeMarginalia=bing_first, ddgBackoff=backoff, selectedSource=r["source"],
                         resultCount=r["resultCount"], durationMs=r["durationMs"], pacingMs=r["pacingMs"],
                         headroomMs=5000-r["durationMs"], resultfulUnder5s=r["resultCount"] > 0 and r["durationMs"] < 5000))
    return dict(bingBeforeMarginaliaRuns=sum(r["bingBeforeMarginalia"] for r in rows),
                laterDdgBackoffBingFirstRuns=sum(r["ddgBackoff"] and r["bingBeforeMarginalia"] for r in rows),
                selectedMarginaliaAfterBingRuns=sum(r["bingBeforeMarginalia"] and r["selectedSource"] == "marginalia" and r["resultCount"] > 0 for r in rows),
                rows=rows)


def historical(raw, label):
    w = base.window(raw, label, True)
    return {**{key: w[key] for key in ("overall", "first", "later", "sources", "sourceItems", "network", "bingProfile", "q002Paths")},
            "routeSummary": route_summary(w["ledger"])}


if __name__ == "__main__" and "--fixtures" in sys.argv:
    def row(path, source, duration=4999):
        return dict(window="fixture", queryId="q002", repetition=1, attempts=[dict(provider=p, status="backoff" if p == "duckduckgo" else "ok") for p in path],
                    source=source, resultCount=int(source != "none"), durationMs=duration, pacingMs=1500)
    assert route_summary([row(["duckduckgo", "bing"], "bing")])["laterDdgBackoffBingFirstRuns"] == 1
    assert route_summary([row(["duckduckgo", "marginalia", "bing"], "bing")])["bingBeforeMarginaliaRuns"] == 0
    assert route_summary([row(["duckduckgo", "bing", "marginalia"], "marginalia")])["selectedMarginaliaAfterBingRuns"] == 1
    assert not route_summary([row(["duckduckgo", "bing"], "bing", 5000)])["rows"][0]["resultfulUnder5s"]
    assert not route_summary([row(["duckduckgo", "bing"], "none", 1)])["rows"][0]["resultfulUnder5s"]
    print("Provider-order, fallback, strict-boundary and fast-empty fixtures passed.")
    sys.exit(0)

if __name__ == "__main__":
    raw = json.loads((HERE / "challenge-headroom-v1-live.json").read_text())
    current = base.window(raw, "current", True)
    output = dict(current=current, routeSummary=route_summary(current["ledger"]),
                  historical={f"window{n}": historical(json.loads((HERE / f"reuse-recovery-windows-v1-w{n}.json").read_text()), f"window{n}") for n in (1, 2, 3)})
    private = ROOT / ".cache/318"
    saved_path = HERE / "challenge-headroom-v1-provenance.json"
    saved = json.loads(saved_path.read_text()) if saved_path.exists() else {}
    frozen = json.loads((private / "frozen.json").read_text()) if (private / "frozen.json").exists() else saved["frozenIdentities"]
    for file, digest in frozen.items():
        assert hashlib.sha256((ROOT / file).read_bytes()).hexdigest() == digest, file
    for file, digest in raw["implementation"].items():
        assert frozen[file] == digest
    assert raw["corpus"]["sha256"] == frozen["evals/providers/wider-repeat-v1.jsonl"]
    (HERE / "challenge-headroom-v1-summary.json").write_text(json.dumps(output, indent=2) + "\n")
    provenance = dict(implementationCommit=(private / "implementation.txt").read_text().strip() if (private / "implementation.txt").exists() else saved["implementationCommit"],
                      productBase="5e58b821e1fada1cf710405ceb046a7c70094c21", frozenIdentities=frozen)
    names = ["README.md", "challenge-headroom-v1.md", "challenge-headroom-v1-analyze.py", "challenge-headroom-v1-verify.mjs", "challenge-headroom-v1-live.json",
             "reuse-recovery-windows-v1-analyze.py", "bing-recovery-v1-analyze.py", "validation-bound-windows-v1-analyze.py", "initial-validation-v1-analyze.py",
             *[f"reuse-recovery-windows-v1-w{n}.json" for n in (1, 2, 3)]]
    provenance["evidenceHashes"] = {file: hashlib.sha256((HERE / file).read_bytes()).hexdigest() for file in names}
    saved_path.write_text(json.dumps(provenance, indent=2) + "\n")
    print(json.dumps(dict(overall=current["overall"], sources=current["sources"], q002=current["perQuery"]["q002"], routes={k:v for k,v in output["routeSummary"].items() if k != "rows"}), indent=2))
