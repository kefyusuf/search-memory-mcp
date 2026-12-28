"""Offline reducer fixtures; never interpreted as live exposure."""
import importlib.util
import json
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("analysis", Path(__file__).with_name("validation-bound-windows-v1-analyze.py"))
analysis = importlib.util.module_from_spec(spec)
spec.loader.exec_module(analysis)


def row(counter=None, duration=1000, result=1):
    phase = {"transportAttempts": 1, "urlValidationMs": 1000}
    if counter is not None:
        phase["validationTimeouts"] = counter
    return dict(window=1, queryId="q002", repetition=1, durationMs=duration, resultCount=result,
                locale={"language": "en"}, source="bing" if result else "none",
                attempts=[dict(provider="marginalia", status="error", durationMs=1000, queryId="q002", repetition=1,
                               startedAt="2026-12-28T00:00:00Z", finishedAt="2026-12-28T00:00:01Z", phaseTimings=phase)])


class ExposureFixtures(unittest.TestCase):
    def test_window_locale_matches_the_actual_unchanged_corpus(self):
        raw = json.loads(Path(__file__).with_name("initial-validation-v1-live.json").read_text())
        out = analysis.window(raw, "historical", False)
        self.assertEqual(out["q002Paths"][0]["locale"]["language"], "tr")
        self.assertEqual({k: v["total"] for k, v in out["perLocale"].items()}, {"en": 15, "tr": 15})

    def test_exact_counter_and_downstream_source(self):
        out = analysis.reduce_ledger([row(1)], True)["validationExposure"]
        self.assertEqual(out["timerExpiries"], 1)
        self.assertEqual(out["downstreamRecoveredRuns"], 1)
        self.assertEqual(out["events"][0]["selectedSource"], "bing")

    def test_rounded_time_is_not_counter_evidence(self):
        self.assertEqual(analysis.reduce_ledger([row()], True)["validationExposure"]["timerExpiries"], 0)
        self.assertIsNone(analysis.reduce_ledger([row()], False)["validationExposure"])

    def test_strict_boundary_empty_and_no_exposure_cohort(self):
        for duration, result, expected in [(4999, 1, 1), (5000, 1, 0), (1, 0, 0)]:
            out = analysis.reduce_ledger([row(1, duration, result)], True)
            self.assertEqual(out["overall"]["resultfulUnder5s"], expected)
            self.assertEqual(out["validationExposure"]["withoutTimeout"]["total"], 0)
            self.assertIsNone(out["validationExposure"]["withoutTimeout"]["p95Ms"])

    def test_malformed_counters_fail(self):
        for count in [-1, .5, True, 2]:
            with self.assertRaises(AssertionError):
                analysis.reduce_ledger([row(count)], True)


if __name__ == "__main__":
    unittest.main()
