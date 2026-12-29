"""Offline replay for #330. Read actual timer values rather than #324 fixed limits."""
import hashlib
import importlib.util
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True
here = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("windows", here / "challenge-headroom-windows-v1-analyze.py")
windows = importlib.util.module_from_spec(spec)
spec.loader.exec_module(windows)


def join_events(raw, window):
    observations = iter(raw["observations"])
    events = []
    for row in window["ledger"]:
        for attempt in row["attempts"]:
            name = attempt["provider"]
            if name not in ("duckduckgo", "bing") or attempt["status"] == "backoff" or attempt.get("cachedEmpty"):
                continue
            obs = next(observations)
            assert obs["provider"] == name
            timers = obs["timers"]
            retries = attempt.get("phaseTimings", {}).get("emptyRetries", 0)
            if name == "bing":
                assert timers[:2] == [15000, 15000] and len(timers) == 2 + retries
            else:
                assert len(timers) == 1
            if obs["ready"] and (name == "duckduckgo" or retries):
                assert 500 <= timers[-1] <= (1500 if name == "duckduckgo" else 2000)
            if name == "duckduckgo" or retries or obs["timeout"] or attempt["status"] == "error":
                events.append(dict(**obs, window=row["window"], query=row["queryId"], repeat=row["repetition"],
                                   retries=retries, status=attempt["status"], error=attempt.get("error"),
                                   providerMs=attempt["durationMs"], totalMs=row["durationMs"],
                                   selected=row["source"], count=row["resultCount"]))
    assert next(observations, None) is None
    return events


def report():
    hashes = json.loads((here / "adaptive-budget-v1-frozen.json").read_text())
    for file, value in hashes.items():
        assert hashlib.sha256((here.parents[1] / file).read_bytes()).hexdigest() == value, file
    raw = [json.loads((here / f"adaptive-budget-v1-w{i}.json").read_text()) for i in range(1, 4)]
    assert all(r["corpus"]["sha256"] == hashes["evals/providers/wider-repeat-v1.jsonl"] for r in raw)
    out = windows.summarize(raw)
    return dict(spacing=out["startSpacingsSeconds"], network=out["networkTotals"],
                events=[e for r,w in zip(raw,out["windows"],strict=True) for e in join_events(r,w)],
                windows=[{k:w[k] for k in ("startedAt","finishedAt","overall","sources","network")} for w in out["windows"]],
                q002=out["pooled"]["observations"]["q002Headroom"],
                **{k:out["pooled"][k] for k in ("overall","first","later","perLocale","perQuery","sources","sourceItems","adverseRuns")})


if __name__ == "__main__":
    print(json.dumps(report(), indent=2))
