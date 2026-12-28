"""Offline all-outcome reduction and descriptive Bing phase cohorts; no live requests."""
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import sys

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
spec = importlib.util.spec_from_file_location("bound_windows", HERE / "validation-bound-windows-v1-analyze.py")
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)


def bing_profile(raw):
    rows = [a["phaseTimings"] for a in raw["attempts"] if a["provider"] == "bing" and "phaseTimings" in a]
    fields = ["urlValidationMs", "dns4Ms", "dns6Ms", "socketLookupMs", "connectAndHeadersMs", "bodyMs", "parseMs", "waitMs"]
    def stats(values):
        values = sorted(values)
        return dict(observations=len(values), zero=sum(v == 0 for v in values),
                    p50Ms=values[math.ceil(len(values) * .5) - 1] if values else None,
                    p95Ms=values[math.ceil(len(values) * .95) - 1] if values else None,
                    maxMs=max(values) if values else None)
    return dict(timedInvocationRecords=len(rows), admittedTransportAttempts=sum(p["transportAttempts"] for p in rows),
                dnsObservedRecords=sum("dns4Ms" in p or "dns6Ms" in p for p in rows),
                nearZeroPrecheckWithoutDns=sum("urlValidationMs" in p and p["urlValidationMs"] <= 1 and "dns4Ms" not in p and "dns6Ms" not in p for p in rows),
                socketLookupObservedRecords=sum("socketLookupMs" in p for p in rows),
                phases={key: stats([p[key] for p in rows if key in p]) for key in fields})


def historical(raw, label):
    window = base.window(raw, label, True)
    return dict(overall=window["overall"], first=window["first"], later=window["later"], q002=window["perQuery"]["q002"],
                sources=window["sources"], sourceItems=window["sourceItems"], network=raw["network"],
                validationTimerExpiries=window["validationExposure"]["timerExpiries"], bingProfile=bing_profile(raw))


if __name__ == "__main__" and "--fixtures" in sys.argv:
    fixture = dict(attempts=[
        dict(provider="bing", phaseTimings=dict(transportAttempts=2, urlValidationMs=0, dns4Ms=0)),
        dict(provider="bing", phaseTimings=dict(transportAttempts=1, urlValidationMs=0)),
        dict(provider="bing", phaseTimings=dict(transportAttempts=1, bodyMs=2)),
        dict(provider="bing", cachedEmpty=True),
    ])
    p = bing_profile(fixture)
    assert (p["timedInvocationRecords"], p["admittedTransportAttempts"], p["dnsObservedRecords"], p["nearZeroPrecheckWithoutDns"]) == (3, 4, 1, 1)
    assert p["phases"]["urlValidationMs"]["observations"] == 2
    assert p["phases"]["dns4Ms"]["zero"] == 1
    assert p["phases"]["dns6Ms"]["p95Ms"] is None
    assert bing_profile(dict(attempts=[]))["timedInvocationRecords"] == 0
    print("Missing/zero DNS, multi-hop and near-zero phase-cohort fixtures passed.")
    sys.exit(0)

if __name__ == "__main__":
    raw = json.loads((HERE / "bing-recovery-v1-live.json").read_text())
    output = dict(current=base.window(raw, "current", True), bingProfile=bing_profile(raw),
                  historical={f"window{n}": historical(json.loads((HERE / f"validation-bound-windows-v1-w{n}.json").read_text()), f"window{n}") for n in (1, 2, 3)})
    path = HERE / "bing-recovery-v1-provenance.json"
    saved = json.loads(path.read_text()) if path.exists() else {}
    private = ROOT / ".cache/314"
    frozen = json.loads((private / "frozen.json").read_text()) if (private / "frozen.json").exists() else saved["frozenIdentities"]
    for file, digest in frozen.items():
        assert hashlib.sha256((ROOT / file).read_bytes()).hexdigest() == digest, file
    for file, digest in raw["implementation"].items():
        assert frozen[file] == digest
    assert raw["corpus"]["sha256"] == frozen["evals/providers/wider-repeat-v1.jsonl"]
    (HERE / "bing-recovery-v1-summary.json").write_text(json.dumps(output, indent=2) + "\n")
    provenance = dict(implementationCommit=(private / "implementation.txt").read_text().strip() if (private / "implementation.txt").exists() else saved["implementationCommit"],
                      productBase=(private / "base.txt").read_text().strip() if (private / "base.txt").exists() else saved["productBase"], frozenIdentities=frozen)
    names = ["README.md", "bing-recovery-v1.md", "bing-recovery-v1-analyze.py", "bing-recovery-v1-verify.mjs", "bing-recovery-v1-live.json",
             "validation-bound-windows-v1-analyze.py", "initial-validation-v1-analyze.py", *[f"validation-bound-windows-v1-w{n}.json" for n in (1, 2, 3)]]
    provenance["evidenceHashes"] = {name: hashlib.sha256((HERE / name).read_bytes()).hexdigest() for name in names}
    path.write_text(json.dumps(provenance, indent=2) + "\n")
    print(json.dumps(dict(overall=output["current"]["overall"], sources=output["current"]["sources"], network=raw["network"], bingProfile=output["bingProfile"]), indent=2))
