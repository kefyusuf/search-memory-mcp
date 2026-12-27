"""Recompute retained provider-only latency and source attribution; no network calls."""
import json
import math
from collections import Counter
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PREFIX = "evals/providers/source-windows-v1"


def read(name):
    return json.loads((ROOT / name).read_text(encoding="utf-8"))


def stats(rows):
    def percentile(key, q):
        values = sorted(row[key] for row in rows)
        return values[math.ceil(len(values) * q) - 1] if values else None

    passed = sum(row["resultCount"] > 0 and row["durationMs"] < 5000 for row in rows)
    return dict(total=len(rows), resultful=sum(row["resultCount"] > 0 for row in rows),
                resultfulUnder5s=passed, rate=passed / len(rows) if rows else None,
                p50Ms=percentile("durationMs", .5), p95Ms=percentile("durationMs", .95),
                maxMs=percentile("durationMs", 1),
                excludingPacingP95Ms=percentile("durationMsExcludingPacing", .95))


def attribute(raw, window):
    rows, attempts = [], [dict(window=window, **a) for a in raw["attempts"]]
    for run in raw["runs"]:
        path = [a for a in attempts if a["queryId"] == run["queryId"] and a["repetition"] == run["repetition"]]
        positive = [a for a in path if a["status"] == "ok"]
        if run["resultCount"] > 0:
            assert len(positive) == 1 and positive[0]["resultCount"] == run["resultCount"]
        else:
            assert not positive
        winner = positive[0]["provider"] if positive else None
        challenge_index = next((i for i, a in enumerate(path)
                                if a["provider"] == "duckduckgo" and a["status"] == "error"
                                and a.get("error") == "challenge"), None)
        observed = (challenge_index is not None and len(path) > challenge_index + 1
                    and path[challenge_index + 1]["provider"] == "bing")
        rows.append(dict(window=window, **run, winner=winner,
                         challengeThenBingBeforeMarginalia=observed,
                         attemptPath=[{k: a[k] for k in ["provider", "status", "cachedEmpty"] if k in a} for a in path]))
    return rows, attempts


def sources(rows):
    return dict(winningCalls=dict(sorted(Counter(r["winner"] or "none" for r in rows).items())),
                returnedItems={name: sum(r["resultCount"] for r in rows if r["winner"] == name)
                               for name in sorted({r["winner"] for r in rows if r["winner"]})},
                observedChallengeBingPaths=sum(r["challengeThenBingBeforeMarginalia"] for r in rows))


def summarize(rows, attempts):
    return dict(overall=stats(rows), sources=sources(rows),
                byRepetition=[dict(repetition=i, **stats([r for r in rows if r["repetition"] == i]),
                                   sources=sources([r for r in rows if r["repetition"] == i])) for i in [1, 2, 3]],
                byQuery=[dict(queryId=f"q{i:03}", **stats([r for r in rows if r["queryId"] == f"q{i:03}"]),
                              sources=sources([r for r in rows if r["queryId"] == f"q{i:03}"])) for i in range(1, 11)],
                firstRepetition=stats([r for r in rows if r["repetition"] == 1]),
                laterRepetitions=stats([r for r in rows if r["repetition"] > 1]),
                providers={p: dict(records=len(a := [x for x in attempts if x["provider"] == p]),
                                   calls=sum(x["status"] != "backoff" and not x.get("cachedEmpty", False) for x in a),
                                   cachedEmpty=sum(bool(x.get("cachedEmpty")) for x in a),
                                   **{s: sum(x["status"] == s for x in a) for s in ["ok", "empty", "error", "backoff"]})
                           for p in ["duckduckgo", "marginalia", "bing"]},
                slowObservations=[dict(**r, attempts=[a for a in attempts if a["window"] == r["window"]
                                  and a["queryId"] == r["queryId"] and a["repetition"] == r["repetition"]])
                                  for r in rows if r["durationMs"] >= 5000 or not r["resultCount"]])


def main():
    windows, all_rows, all_attempts = [], [], []
    for i in [1, 2, 3]:
        raw = read(f"{PREFIX}-w{i}.json")
        assert len(raw["runs"]) == 30 and raw["delayMs"] == 1500 and raw["repeats"] == 3 and raw["concurrency"] == 1
        assert raw["network"]["requests"] <= 100 and raw["cost"]["reservedUpperBound"] == 0
        for row in raw["runs"]:
            assert row["durationMs"] == row["pacingMs"] + row["durationMsExcludingPacing"]
            assert row["locale"]["source"] == "fixture"
            assert row["locale"]["language"] == ("en" if int(row["queryId"][1:]) % 2 else "tr")
        rows, attempts = attribute(raw, i)
        all_rows += rows
        all_attempts += attempts
        windows.append(dict(window=i, startedAt=raw["startedAt"], finishedAt=raw["finishedAt"],
                            network=raw["network"], **summarize(rows, attempts)))
    starts = [datetime.fromisoformat(w["startedAt"].replace("Z", "+00:00")) for w in windows]
    spacing = [(b - a).total_seconds() for a, b in zip(starts, starts[1:])]
    assert all(seconds >= 300 for seconds in spacing)
    historical = []
    for label, files in [("#288 prior order", [f"evals/providers/time-windows-v1-w{i}.json" for i in [1, 2, 3]]),
                         ("#290 single new-order window", ["evals/providers/challenge-recovery-v1.json"])]:
        rows, attempts = [], []
        for i, file in enumerate(files, 1):
            r, a = attribute(read(file), i)
            rows += r
            attempts += a
        historical.append(dict(label=label, receipts=files, **summarize(rows, attempts)))
    report = dict(issue=292, implementationCommit="34b1c43509ba411698298743a749cfd219ae7fa3",
                  thresholdMs=5000, strictThreshold=True, startSpacingSeconds=spacing,
                  windows=windows, pooled=summarize(all_rows, all_attempts), sourceRows=all_rows,
                  network={key: sum(w["network"][key] for w in windows) for key in ["requests", "failures", "rejected"]},
                  historicalComparisons=historical,
                  limitations="Clustered same-evening windows; source means winning provider, not result-domain/relevance equivalence or a causal effect. No sustained SLO or independent-trial confidence interval.")
    (ROOT / f"{PREFIX}-summary.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(dict(windows=[dict(window=w["window"], **w["overall"], sources=w["sources"]) for w in windows],
                         pooled=report["pooled"]["overall"], sources=report["pooled"]["sources"],
                         network=report["network"], spacing=spacing), indent=2))


if __name__ == "__main__":
    main()
