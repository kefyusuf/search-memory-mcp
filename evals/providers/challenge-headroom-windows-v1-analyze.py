"""Offline time-separated all-outcome reduction; never calls providers."""
import hashlib
import importlib.util
import json
import sys
from datetime import datetime
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
PREFIX = "challenge-headroom-windows-v1"
spec = importlib.util.spec_from_file_location("challenge_headroom", HERE / "challenge-headroom-v1-analyze.py")
prior = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prior)
base = prior.base


def observations(ledger):
    routes = prior.route_summary(ledger)
    sources = sorted({r["source"] for r in ledger})
    recoveries = []
    for r in ledger:
        for i, a in enumerate(r["attempts"]):
            if a["provider"] != "bing" or a["status"] not in ("empty", "error"):
                continue
            later = r["attempts"][i+1:]
            recoveries.append(dict(window=r["window"], queryId=r["queryId"], repetition=r["repetition"],
                                   bingStatus=a["status"], marginaliaAttempted=any(a["provider"] == "marginalia" for a in later),
                                   selectedSource=r["source"], resultCount=r["resultCount"], durationMs=r["durationMs"],
                                   resultfulUnder5s=r["resultCount"] > 0 and r["durationMs"] < 5000))
    return dict(routes=routes, q002Headroom=[r for r in routes["rows"] if r["queryId"] == "q002"],
                sourceCohorts={s: base.base.metrics([r for r in ledger if r["source"] == s]) for s in sources},
                bingEmptyErrorPaths=recoveries)


def observed(raw, label):
    w = base.window(raw, label, True)
    return dict(**w, observations=observations(w["ledger"]))


def validate_windows(raw):
    assert len(raw) == 3
    stamps = lambda r, k: datetime.fromisoformat(r[k])
    spacings = [(stamps(raw[n], "startedAt") - stamps(raw[n-1], "startedAt")).total_seconds() for n in (1, 2)]
    assert min(spacings) >= 300
    assert all(stamps(raw[n], "startedAt") > stamps(raw[n-1], "finishedAt") for n in (1, 2))
    return spacings


def summarize(raw):
    spacings = validate_windows(raw)
    windows = [observed(r, n) for n, r in enumerate(raw, 1)]
    ledger = [r for w in windows for r in w["ledger"]]
    pooled = dict(**base.base.reduce_ledger(ledger, True),
                  bingProfile=base.phase.bing_profile(dict(attempts=[a for r in raw for a in r["attempts"]])),
                  reuseRecoveryTelemetryAvailable=True, reuseRecovery=base.counters(ledger, True),
                  observations=observations(ledger))
    return dict(windows=windows, pooled=pooled, startSpacingsSeconds=spacings,
                networkTotals={key: sum(r["network"][key] for r in raw) for key in ("requests", "failures", "rejected")})


if __name__ == "__main__":
    raw = [json.loads((HERE / f"{PREFIX}-w{n}.json").read_text()) for n in (1, 2, 3)]
    output = summarize(raw)
    output["historical"] = {"initial318": observed(json.loads((HERE / "challenge-headroom-v1-live.json").read_text()), "historical318"),
                            **{f"window316_{n}": observed(json.loads((HERE / f"reuse-recovery-windows-v1-w{n}.json").read_text()), f"historical316_{n}") for n in (1, 2, 3)}}
    private = ROOT / ".cache/320"
    saved_path = HERE / f"{PREFIX}-provenance.json"
    saved = json.loads(saved_path.read_text()) if saved_path.exists() else {}
    frozen = json.loads((private / "frozen.json").read_text()) if (private / "frozen.json").exists() else saved["frozenIdentities"]
    for file, digest in frozen.items():
        assert hashlib.sha256((ROOT / file).read_bytes()).hexdigest() == digest, file
    for r in raw:
        assert r["corpus"]["sha256"] == frozen["evals/providers/wider-repeat-v1.jsonl"]
        for file, digest in r["implementation"].items():
            assert frozen[file] == digest
    (HERE / f"{PREFIX}-summary.json").write_text(json.dumps(output, indent=2) + "\n")
    provenance = dict(protocolCommit=(private / "protocol.txt").read_text().strip() if (private / "protocol.txt").exists() else saved["protocolCommit"],
                      productBase="6a4ec003368c3ed118f782077320da467ba10017", frozenIdentities=frozen)
    names = ["README.md", f"{PREFIX}.md", f"{PREFIX}-analyze.py", f"{PREFIX}-test.py", f"{PREFIX}-verify.mjs",
             "challenge-headroom-v1-analyze.py", "reuse-recovery-windows-v1-analyze.py", "bing-recovery-v1-analyze.py",
             "validation-bound-windows-v1-analyze.py", "initial-validation-v1-analyze.py", "challenge-headroom-v1-live.json",
             *[f"{PREFIX}-w{n}.json" for n in (1, 2, 3)], *[f"reuse-recovery-windows-v1-w{n}.json" for n in (1, 2, 3)]]
    provenance["evidenceHashes"] = {file: hashlib.sha256((HERE / file).read_bytes()).hexdigest() for file in names}
    saved_path.write_text(json.dumps(provenance, indent=2) + "\n")
    print(json.dumps(dict(overall=output["pooled"]["overall"], sources=output["pooled"]["sources"],
                          q002=output["pooled"]["observations"]["q002Headroom"], spacings=output["startSpacingsSeconds"], network=output["networkTotals"]), indent=2))
