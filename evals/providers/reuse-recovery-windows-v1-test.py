"""Offline exact-counter fixtures, never live exposure."""
import importlib.util
from pathlib import Path
import sys
import unittest

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("analysis", Path(__file__).with_name("reuse-recovery-windows-v1-analyze.py"))
analysis = importlib.util.module_from_spec(spec)
spec.loader.exec_module(analysis)


def row(counts, duration=4999, result=1, hops=1):
    return dict(window=1, queryId="q002", repetition=1, durationMs=duration, resultCount=result, source="bing" if result else "none",
                attempts=[dict(provider="bing", status="ok", resultCount=1, durationMs=100,
                               startedAt="2026-12-28T00:00:00Z", finishedAt="2026-12-28T00:00:01Z",
                               phaseTimings=dict(transportAttempts=hops, **counts))])


class ExactCounterFixtures(unittest.TestCase):
    def test_extended_subset_and_multihop_unique_run(self):
        out = analysis.counters([row(dict(validationReuseHits=2, extendedValidationReuseHits=1), hops=2)], True)
        self.assertEqual(out["totals"]["validationReuseHits"], 2)
        self.assertEqual(out["bingCohorts"]["validationReuseHits"]["total"], 1)
        self.assertEqual(out["bingCohorts"]["extendedValidationReuseHits"]["resultfulUnder5s"], 1)

    def test_boundary_and_fast_empty(self):
        for duration, result in [(5000, 1), (1, 0)]:
            out = analysis.counters([row(dict(recoveryTripsAvoided=1), duration, result)], True)
            self.assertEqual(out["bingCohorts"]["recoveryTripsAvoided"]["resultfulUnder5s"], 0)

    def test_missing_current_zero_historical_unavailable(self):
        self.assertEqual(analysis.counters([row({})], True)["totals"]["validationReuseHits"], 0)
        self.assertIsNone(analysis.counters([row({})], False))
        self.assertIsNone(analysis.counters([row({})], True)["bingCohorts"]["extendedValidationReuseHits"]["p95Ms"])

    def test_rejects_malformed_and_inconsistent_counters(self):
        for counts in [dict(validationReuseHits=True), dict(validationReuseHits=-1), dict(validationReuseHits=.5),
                       dict(validationReuseHits=2**53), dict(extendedValidationReuseHits=1), dict(recoveryTripsAvoided=2)]:
            with self.assertRaises(AssertionError):
                analysis.counters([row(counts)], True)

    def test_retains_rejected_budget_outcomes(self):
        import json
        raw = json.loads(Path(__file__).with_name("bing-recovery-v1-live.json").read_text())
        raw["network"]["rejected"] = 1
        out = analysis.window(raw, "fixture", False)
        self.assertEqual(out["network"]["rejected"], 1)
        self.assertEqual(out["overall"]["resultfulUnder5s"], 0)


if __name__ == "__main__":
    unittest.main()
