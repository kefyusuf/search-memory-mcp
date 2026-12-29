"""Offline replay for #324. Run from the repository root after building."""
import hashlib
import importlib.util
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True
here = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("prior", here / "challenge-headroom-windows-v1-analyze.py")
prior = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prior)


def exposure(raw, window):
    observations = iter(raw["observations"])
    events = []
    for run in window["ledger"]:
        for attempt in run["attempts"]:
            provider = attempt["provider"]
            if provider not in ("duckduckgo", "bing") or attempt["status"] == "backoff" or attempt.get("cachedEmpty"):
                continue
            obs = next(observations)
            assert obs["provider"] == provider
            assert not obs["timeout"] or attempt["status"] == "error"
            retries = attempt.get("phaseTimings", {}).get("emptyRetries", 0)
            assert retries in (0, 1)
            limit = (1500 if provider == "duckduckgo" else 1000 if retries else None) if obs["ready"] else None
            events.append(dict(**obs, window=run["window"], queryId=run["queryId"], repetition=run["repetition"],
                               retries=retries, limitMs=limit, providerMs=attempt["durationMs"], status=attempt["status"],
                               error=attempt.get("error"), source=run["source"], resultCount=run["resultCount"],
                               durationMs=run["durationMs"], strict=run["resultCount"] > 0 and run["durationMs"] < 5000))
    assert next(observations, None) is None
    return events


def report(raw):
    out = prior.summarize(raw)
    events = [e for r, w in zip(raw, out["windows"], strict=True) for e in exposure(r, w)]
    return dict(spacing=out["startSpacingsSeconds"], network=out["networkTotals"],
                windows=[{k:w[k] for k in ("startedAt","finishedAt","overall","sources","network")} for w in out["windows"]],
                **{k:out["pooled"][k] for k in ("overall","first","later","perLocale","perQuery","sources","sourceItems","adverseRuns")},
                q002=out["pooled"]["observations"]["q002Headroom"], events=events)


if __name__ == "__main__":
    hashes = json.loads((here / "fallback-limits-v1-frozen.json").read_text())
    for file, value in hashes.items():
        data = Path(file).read_bytes()
        if file.endswith("fallback-limits-v1-live.mjs"):
            # The published runner includes a post-run explanatory comment.
            data = data.replace(b" {\n  // Suppress provider diagnostics that may contain query text.\n};", b" {};")
        assert hashlib.sha256(data).hexdigest() == value, file
    raw = [json.loads((here / f"fallback-limits-v1-w{i}.json").read_text()) for i in range(1,4)]
    assert all(r["corpus"]["sha256"] == hashes["evals/providers/wider-repeat-v1.jsonl"] for r in raw)
    print(json.dumps(report(raw), indent=2))
