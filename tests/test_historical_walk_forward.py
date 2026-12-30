import json
import unittest

from scripts import historical_walk_forward as hw


def row(game, kickoff, captured, status, probability=0.6, push=0.0, score=90,
        market="points", player_id="1", side="over", line=20.5, model="m1", sport="NBA"):
    return {
        "sport": sport, "gameId": game, "modelVersion": model, "playerId": player_id,
        "player": "Test Player", "market": market, "side": side, "line": line,
        "score": score, "probability": probability, "pushProbability": push,
        "eligible": True, "reviewRequired": False,
        "startsAt": kickoff, "capturedAt": captured,
        "outcome": {"status": status},
    }


class HistoricalWalkForwardTests(unittest.TestCase):
    def test_history_requires_pregame_capture_and_final_outcome(self):
        rows = [
            row("g1", "2026-12-20T00:00:00+00:00", "2026-12-19T23:00:00+00:00", "win"),
            row("g2", "2026-12-20T00:00:00+00:00", "2026-12-20T00:00:00+00:00", "win"),
            row("g3", "2026-12-20T00:00:00+00:00", "2026-12-19T23:00:00+00:00", "pending"),
            row("g4", "2026-12-20T00:00:00+00:00", "2026-12-19T23:00:00+00:00", "win", score=10),
        ]
        out = hw.historical_rows(rows)
        self.assertEqual([r["game"] for r in out], ["g1"])
        self.assertEqual(out[0]["grade"], "won")
        self.assertEqual(out[0]["resolved"], "2026-12-20T12:00:00+00:00")

    def test_holdout_uses_only_earlier_settled_training_games(self):
        records = []
        for i in range(60):
            day = 1 + i // 2
            kickoff = f"2026-12-{day:02d}T00:00:00+00:00"
            for j in range(9):
                records.append({
                    "game": f"g{i}", "kickoff": kickoff,
                    "captured": "2026-12-24T18:00:00+00:00",
                    "resolved": f"2026-12-{day:02d}T12:00:00+00:00",
                    "grade": "won" if (i + j) % 2 else "lost", "p": 0.55, "model": "m1",
                    "sport": "NBA",
                })
        # 60 games => test_count = max(10, 12) = 12; test starts at day 25.
        # Training rows on days 25+ would be future results for test forecasts.
        result = hw.chronological_holdout(records)
        self.assertFalse(result["promote"])
        self.assertFalse(result["counts_toward_live_forward"])
        self.assertLessEqual(result["train_games"], 48)
        self.assertEqual(result["test_games"], 12)
        self.assertEqual(result["status"], "HOLDOUT_DIAGNOSTIC_ONLY")

    def test_holdout_reports_insufficient_coverage_without_lowering_rule(self):
        records = [{
            "game": f"g{i}", "kickoff": f"2026-12-{1 + i:02d}T00:00:00+00:00",
            "captured": "2026-11-30T00:00:00+00:00",
            "resolved": f"2026-12-{1 + i:02d}T12:00:00+00:00",
            "grade": "won", "p": 0.55,
        } for i in range(12)]
        result = hw.chronological_holdout(records)
        self.assertEqual(result["status"], "INSUFFICIENT_GAME_COVERAGE")
        self.assertEqual(result["required"]["train_games"], 30)
        self.assertEqual(result["required"]["test_games"], 10)
        self.assertEqual(result["required"]["train_resolved"], 200)
        self.assertEqual(result["required"]["test_resolved"], 100)

    def test_clustering_reports_effective_rows_below_raw_picks(self):
        records = []
        for g in range(20):
            for _ in range(10):
                records.append({"game": f"g{g}", "grade": "won" if g % 2 else "lost"})
        d = hw.clustering_diagnostics(records)
        self.assertEqual(d["games"], 20)
        self.assertEqual(d["picks"], 200)
        self.assertEqual(d["picks_per_game"], 10.0)
        self.assertLessEqual(d["effective_rows"], 200)

    def test_existing_research_reads_checked_in_artifacts(self):
        report = hw.existing_research()
        self.assertIn("nba_daily_learning", report)
        self.assertIn("nfl_td_probability_model", report)
        self.assertIn("nfl_weekly_history", report)
        audit = json.loads((hw.ROOT / "data" / "history_audit.json").read_text())
        weeks = audit["weeks"]
        eligible = [w for w in weeks if w["eligible_for_accuracy"]]
        self.assertGreaterEqual(len(eligible), 8)
        self.assertEqual(len({w["week"] for w in weeks}), len(weeks))
        self.assertEqual(audit["errors"], [])
        for week in eligible:
            self.assertTrue(week["snapshot_present"])
            self.assertTrue(week["results_present"])
            self.assertGreater(week["graded_players"], 0)
            self.assertIsNone(week["warning"])
        self.assertEqual(audit["eligible_graded_weeks"], len(eligible))
        self.assertEqual(report["nfl_weekly_history"]["eligible_graded_weeks"], len(eligible))
        self.assertEqual(report["nfl_td_probability_model"]["test_weeks"], 2)


if __name__ == "__main__":
    unittest.main()
