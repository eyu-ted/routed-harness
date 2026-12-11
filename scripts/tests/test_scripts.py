"""Tests for analyze.py, attach_outcomes.py and brier.py (stdlib unittest; no API calls).

    python -m unittest discover -s scripts/tests -v

The fixture is the real Phase 3 session (docs/probes/phase3/): one routed task with 14 level-1 and
8 level-2 assistant messages (3 of them provider errors), one delegation, one model switch, one
effort-only switch, and the plugin's own receipt for it.
"""

from __future__ import annotations

import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import analyze  # noqa: E402
import attach_outcomes  # noqa: E402
import brier  # noqa: E402

PHASE3 = ROOT / "docs" / "probes" / "phase3"


def make_job(tmp: Path, model: str = "pi-route/auto", reward: float | None = 1.0) -> Path:
    job = tmp / "job"
    agent = job / "demo__1__abc" / "agent"
    (agent / "pi" / "sessions").mkdir(parents=True)
    (agent / "pi-route" / "children").mkdir(parents=True)
    (job / "config.json").write_text(json.dumps({"agents": [{"model_name": model}]}), encoding="utf-8")
    for f in (PHASE3 / "sessions").glob("*.jsonl"):
        shutil.copy(f, agent / "pi" / "sessions")
    if model == "pi-route/auto":
        for f in (PHASE3 / "traces").glob("*.jsonl"):
            shutil.copy(f, agent / "pi-route")
        for f in (PHASE3 / "traces" / "children").glob("*.jsonl"):
            shutil.copy(f, agent / "pi-route" / "children")
    result = {
        "task_name": "swe-rebench/demo__1",
        "verifier_result": {"rewards": {"reward": reward}} if reward is not None else None,
        "agent_execution": {"started_at": "2026-12-10T14:06:52Z", "finished_at": "2026-12-10T14:09:00Z"},
    }
    (job / "demo__1__abc" / "result.json").write_text(json.dumps(result), encoding="utf-8")
    return job


class AnalyzeTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def trial_row(self, **kw):
        job = make_job(self.tmp, **kw)
        cfg = analyze.config_label(json.loads((job / "config.json").read_text()))
        t = analyze.read_trial(job / "demo__1__abc", cfg)
        return cfg, t, analyze.trial_figures(t, analyze.load_prices())

    def test_counts_from_sessions(self):
        cfg, _, r = self.trial_row()
        self.assertEqual(cfg, "Best")
        self.assertEqual((r["calls_level1"], r["calls_level2"], r["error_calls"]), (14, 8, 3))
        self.assertEqual(r["switches"], {"model": 1, "effort_only": 1})
        self.assertEqual(r["delegations"], 1)
        self.assertTrue(r["plugin_loaded"])
        self.assertTrue(r["passed"])
        self.assertEqual(r["agent_seconds"], 128.0)

    def test_receipt_matches_independent_count(self):
        _, _, r = self.trial_row()
        rc = r["receipt_check"]
        self.assertTrue(rc["match"], rc)
        self.assertEqual(rc["receipt_calls"], 19)  # successful calls only

    def test_cost_split_adds_up(self):
        _, _, r = self.trial_row()
        c = r["list_cost_usd"]
        self.assertAlmostEqual(c["uncached_input"] + c["cached_input"] + c["output"], c["total"], places=8)
        self.assertEqual(r["unpriced_models"], [])

    def test_config_labels(self):
        self.assertEqual(analyze.config_label({"agents": [{"model_name": "google/gemini-3.5-flash-lite"}]}), "A")
        self.assertEqual(
            analyze.config_label({"agents": [{"model_name": "nvidia/nemotron-3.5-lightning-30b-a3b"}]}), "B"
        )

    def test_no_reward_is_not_a_pass(self):
        _, _, r = self.trial_row(reward=None)
        self.assertFalse(r["passed"])

    def test_switch_rules(self):
        def call(model, thinking, ok=True, level=1):
            return analyze.Call(level, model, ok, thinking, 0, 0, 0, 0, 0, None, None)

        calls = [
            call("g", "medium"),
            call("n", "low"),          # model switch
            call("n", "high", ok=False),  # errors are skipped
            call("n", "high"),          # effort-only switch
            call("g", "medium", level=2),  # level 2 is not a switch
            call("n", "high"),
        ]
        self.assertEqual(analyze.count_switches(calls), {"model": 1, "effort_only": 1})

    def test_table_renders(self):
        job = make_job(self.tmp)
        rc = analyze.main([str(job), "--md", str(self.tmp / "t.md")])
        self.assertEqual(rc, 0)
        self.assertIn("| Best | 1/1 |", (self.tmp / "t.md").read_text(encoding="utf-8"))


class AttachOutcomesTest(unittest.TestCase):
    def test_appends_once_to_level1_trace_only(self):
        tmp = Path(tempfile.mkdtemp())
        try:
            job = make_job(tmp)
            attach_outcomes.attach(job)
            attach_outcomes.attach(job)
            counts = {
                p.name: sum(1 for r in analyze.read_jsonl(p) if r.get("event") == "outcome")
                for p in (job / "demo__1__abc" / "agent" / "pi-route").glob("*.jsonl")
            }
            self.assertEqual(sorted(counts.values()), [0, 1])  # parent trace once, child trace never
            self.assertIn("demo__1", (job / "outcomes.csv").read_text(encoding="utf-8"))
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


class BrierTest(unittest.TestCase):
    def test_reads_frozen_predictions(self):
        preds = brier.read_predictions((ROOT / "PREDICTIONS.md").read_text(encoding="utf-8"))
        self.assertEqual(preds, {"S1": 0.15, "S2": 0.55, "S3": 0.10})

    def test_score(self):
        outcomes = brier.read_outcomes(
            "| Scenario | Happened | Evidence |\n|---|---|---|\n| S1 | no | x |\n| S2 | yes | y |\n| S3 | no | z |\n"
        )
        score, _ = brier.brier({"S1": 0.15, "S2": 0.55, "S3": 0.10}, outcomes)
        self.assertAlmostEqual(score, (0.15**2 + 0.45**2 + 0.10**2) / 3)

    def test_missing_outcome_is_an_error(self):
        with self.assertRaises(ValueError):
            brier.brier({"S1": 0.1, "S2": 0.2}, {"S1": 0})


if __name__ == "__main__":
    unittest.main()
