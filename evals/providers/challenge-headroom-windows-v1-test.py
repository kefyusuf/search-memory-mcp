"""Offline boundary and window separation fixtures; no provider calls."""
import importlib.util
import json
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("headroom_windows", HERE / "challenge-headroom-windows-v1-analyze.py")
analysis = importlib.util.module_from_spec(spec)
spec.loader.exec_module(analysis)


class HeadroomWindowsTests(unittest.TestCase):
    def test_strict_boundary_and_resultless_headroom(self):
        def row(duration, count):
            return dict(window=1, queryId="q002", repetition=1, durationMs=duration,
                        pacingMs=1500, resultCount=count, source="bing" if count else "none",
                        attempts=[dict(provider="duckduckgo", status="backoff"), dict(provider="bing", status="ok" if count else "empty")])
        out = analysis.observations([row(4999, 1), row(5000, 1), row(1, 0)])
        self.assertEqual([r["headroomMs"] for r in out["q002Headroom"]], [1, 0, 4999])
        self.assertEqual([r["resultfulUnder5s"] for r in out["q002Headroom"]], [True, False, False])
        self.assertEqual(out["sourceCohorts"]["none"]["resultfulUnder5s"], 0)

    def test_spacing_requires_nonoverlap_and_three_windows(self):
        rows = [dict(startedAt=f"2026-12-28T20:{n:02}:00Z", finishedAt=f"2026-12-28T20:{n+1:02}:00Z") for n in (0, 5, 10)]
        self.assertEqual(analysis.validate_windows(rows), [300, 300])
        with self.assertRaises(AssertionError):
            analysis.validate_windows(rows[:2])
        with self.assertRaises(AssertionError):
            analysis.validate_windows([rows[0], rows[0], rows[2]])
        with self.assertRaises(AssertionError):
            analysis.validate_windows([{**rows[0], "finishedAt": rows[1]["startedAt"]}, *rows[1:]])

    def test_retained_prior_panel_and_corpus_are_not_relabelled(self):
        prior = analysis.observed(json.loads((HERE / "challenge-headroom-v1-live.json").read_text()), "historical318")
        self.assertEqual(prior["overall"]["resultfulUnder5s"], 27)
        first = prior["observations"]["q002Headroom"][0]
        self.assertEqual((first["headroomMs"], first["window"]), (2868, "historical318"))
        self.assertEqual(prior["q002Paths"][0]["locale"]["language"], "tr")
        self.assertEqual(prior["observations"]["routes"]["selectedMarginaliaAfterBingRuns"], 1)

    def test_pool_preserves_every_adverse_search_and_window_identity(self):
        raw = json.loads((HERE / "challenge-headroom-v1-live.json").read_text())
        # Repeated retained data is an offline fixture, never three live observations.
        fixtures = [{**raw, "startedAt": f"2026-12-28T20:{m:02}:00Z",
                     "finishedAt": f"2026-12-28T20:{m+2:02}:00Z"} for m in (0, 5, 10)]
        out = analysis.summarize(fixtures)
        self.assertEqual(out["pooled"]["overall"]["total"], 90)
        self.assertEqual(out["pooled"]["overall"]["resultfulUnder5s"], 81)
        self.assertEqual(len(out["pooled"]["adverseRuns"]), 9)
        self.assertEqual(out["pooled"]["sources"], {"bing": 87, "marginalia": 3})
        self.assertEqual(len(out["pooled"]["observations"]["q002Headroom"]), 9)
        self.assertEqual({r["window"] for r in out["pooled"]["adverseRuns"]}, {1, 2, 3})


if __name__ == "__main__":
    unittest.main()
