"""Offline fixture and independent raw-receipt checks for source-window analysis."""
import argparse
import hashlib
import importlib.util
import json
import math
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("analysis", Path(__file__).with_name("source-windows-v1-analyze.py"))
analysis = importlib.util.module_from_spec(spec)
spec.loader.exec_module(analysis)


def fixtures():
    run = dict(queryId="q001", repetition=1, resultCount=2)
    blocked = dict(provider="duckduckgo", status="error", error="challenge", queryId="q001", repetition=1, resultCount=0)
    bing = dict(provider="bing", status="ok", queryId="q001", repetition=1, resultCount=2)
    rows, _ = analysis.attribute(dict(runs=[run], attempts=[blocked, bing]), 1)
    assert rows[0]["winner"] == "bing" and rows[0]["challengeThenBingBeforeMarginalia"]
    empty = dict(bing, status="empty", resultCount=0)
    marginalia = dict(bing, provider="marginalia")
    rows, _ = analysis.attribute(dict(runs=[run], attempts=[blocked, empty, marginalia]), 1)
    assert rows[0]["winner"] == "marginalia" and rows[0]["challengeThenBingBeforeMarginalia"]
    rows, _ = analysis.attribute(dict(runs=[dict(run, resultCount=0)], attempts=[blocked, empty]), 1)
    assert rows[0]["winner"] is None and analysis.sources(rows)["winningCalls"] == {"none": 1}
    edge = [dict(resultCount=1, durationMs=t, durationMsExcludingPacing=t) for t in [4999, 5000, 5001]]
    assert analysis.stats(edge)["resultfulUnder5s"] == 1
    try:
        analysis.attribute(dict(runs=[run], attempts=[dict(bing, resultCount=1)]), 1)
    except AssertionError:
        pass
    else:
        raise AssertionError("Mismatched result attribution must fail")
    print("Offline source attribution, fallback, resultless, mismatch and strict-threshold fixtures passed.")


def verify():
    read = lambda name: json.loads((ROOT / name).read_text(encoding="utf-8"))
    summary = read("evals/providers/source-windows-v1-summary.json")
    all_rows, starts = [], []

    def check(rows, expected):
        assert len(rows) == expected["total"]
        assert sum(r["resultCount"] > 0 for r in rows) == expected["resultful"]
        assert sum(r["resultCount"] > 0 and r["durationMs"] < 5000 for r in rows) == expected["resultfulUnder5s"]
        for field, key, q in [("p50Ms", "durationMs", .5), ("p95Ms", "durationMs", .95), ("maxMs", "durationMs", 1),
                              ("excludingPacingP95Ms", "durationMsExcludingPacing", .95)]:
            values = sorted(r[key] for r in rows)
            assert expected[field] == values[math.ceil(q * len(values)) - 1]

    for i, window in enumerate(summary["windows"], 1):
        raw = read(f"evals/providers/source-windows-v1-w{i}.json")
        all_rows += raw["runs"]
        starts.append(datetime.fromisoformat(raw["startedAt"].replace("Z", "+00:00")))
        check(raw["runs"], window["overall"])
        for group in window["byQuery"]:
            check([r for r in raw["runs"] if r["queryId"] == group["queryId"]], group)
        for group in window["byRepetition"]:
            check([r for r in raw["runs"] if r["repetition"] == group["repetition"]], group)
        winners, items = Counter(), Counter()
        for row in raw["runs"]:
            path = [a for a in raw["attempts"] if (a["queryId"], a["repetition"]) == (row["queryId"], row["repetition"])]
            positive = [a for a in path if a["status"] == "ok"]
            winner = positive[-1]["provider"] if positive else None
            winners[winner or "none"] += 1
            if winner:
                assert len(positive) == 1 and positive[0]["resultCount"] == row["resultCount"]
                items[winner] += row["resultCount"]
            else:
                assert row["resultCount"] == 0
            exported = next(r for r in summary["sourceRows"] if (r["window"], r["queryId"], r["repetition"]) == (i, row["queryId"], row["repetition"]))
            assert exported["winner"] == winner
        assert dict(winners) == window["sources"]["winningCalls"] and dict(items) == window["sources"]["returnedItems"]
        assert window["network"] == raw["network"] and raw["network"]["requests"] <= 100
        assert len(window["slowObservations"]) == sum(r["durationMs"] >= 5000 or not r["resultCount"] for r in raw["runs"])
    assert len(all_rows) == 90
    check(all_rows, summary["pooled"]["overall"])
    spacing = [(b - a).total_seconds() for a, b in zip(starts, starts[1:])]
    assert spacing == summary["startSpacingSeconds"] and min(spacing) >= 300
    provenance = read("evals/providers/source-windows-v1-provenance.json")
    for file, digest in provenance["hashes"].items():
        assert hashlib.sha256((ROOT / file).read_bytes()).hexdigest() == digest, file
    print("Independent raw latency/source counts, every query/repetition, spacing, adverse observations and provenance hashes passed.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--fixtures-only", action="store_true")
    args = parser.parse_args()
    fixtures()
    if not args.fixtures_only:
        verify()
