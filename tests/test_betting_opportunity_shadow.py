import copy
import datetime as dt
import unittest

from scripts import betting_opportunity_shadow as shadow
from scripts.betting_opportunity_backtest import no_vig_pair


def at(day, hour=12):
    return dt.datetime(2026, 12, day, hour, 0, tzinfo=dt.timezone.utc).isoformat().replace("+00:00", "Z")


def entry(**overrides):
    row = {
        "entry_key": "entry1",
        "sport": "NBA",
        "game_id": "g1",
        "player_id": "p1",
        "player_name": "Test Player",
        "market": "points",
        "provider_market": "player_points",
        "side": "over",
        "quote_side": "Over",
        "quote_line_type": "main",
        "line": 20.5,
        "american_odds": 120,
        "opposite_american_odds": -140,
        "forecast_at": at(24, 11),
        "observed_at": at(24, 12),
        "opposite_observed_at": at(24, 12),
        "board_fetched_at": "2026-12-24T12:05:00Z",
        "tipoff": "2026-12-25T00:00:00Z",
        "provider_event_id": "e1",
        "win_probability": 0.55,
        "push_probability": 0,
        "model_version": "m1",
        "matchup_score": 85,
    }
    row.update(overrides)
    return row


def grade(key="entry1", result="won", resolved="2026-12-25T03:00:00Z"):
    return {"entry_key": key, "grade": result, "resolved_at": resolved}


def event(**overrides):
    row = {
        "sport": "basketball_nba",
        "provider_event_id": "e1",
        "commence_time": "2026-12-25T00:00:00Z",
        "closing": [
            {
                "market": "player_points",
                "player": "Player, Test",
                "side": "Over",
                "line": 20.5,
                "line_type": "main",
                "price": -110,
                "closing_at": "2026-12-24T23:40:00Z",
                "closing_last_seen_at": "2026-12-24T23:50:00Z",
                "is_stale": False,
            },
            {
                "market": "player_points",
                "player": "Player, Test",
                "side": "Under",
                "line": 20.5,
                "line_type": "main",
                "price": -110,
                "closing_at": "2026-12-24T23:40:00Z",
                "closing_last_seen_at": "2026-12-24T23:50:00Z",
                "is_stale": False,
            },
        ],
    }
    row.update(overrides)
    return row


def lock():
    return shadow.load_shadow_lock()


class ShadowLockTests(unittest.TestCase):
    def test_lock_is_frozen_and_starts_december_24(self):
        config = lock()
        self.assertEqual(config["start"], "2026-12-24T00:00:00Z")
        weights = shadow.shadow_weights(config)
        self.assertEqual(weights["NBA"]["weight"], 0.95)
        self.assertEqual(weights["NFL"]["weight"], 1.0)
        self.assertEqual(config["minimums"]["minimum_games"], 10)
        self.assertEqual(config["minimums"]["minimum_rows"], 50)
        self.assertEqual(config["minimums"]["preferred_games"], 30)
        self.assertEqual(config["minimums"]["preferred_rows"], 100)


class ShadowSnapshotTests(unittest.TestCase):
    def test_snapshot_uses_only_entry_fields(self):
        config = lock()
        weights = shadow.shadow_weights(config)
        row = entry()
        first = shadow.entry_model_snapshot(row, weights)
        expected_a = no_vig_pair(120, -140)["no_vig_side"]
        self.assertAlmostEqual(first["entry_no_vig"], expected_a, places=9)
        self.assertAlmostEqual(first["models"]["A"]["probability"], expected_a, places=9)
        self.assertAlmostEqual(first["models"]["B"]["probability"], 0.55, places=9)
        self.assertIsNotNone(first["models"]["C"]["probability"])
        # Changing a closing quote or an outcome does not change the entry snapshot.
        changed = dict(row, closing_price=-999, grade="lost", outcome="loss")
        self.assertEqual(first, shadow.entry_model_snapshot(changed, weights))

    def test_missing_opposite_quote_removes_a_and_c_from_snapshot(self):
        weights = shadow.shadow_weights(lock())
        row = entry(opposite_american_odds=None, opposite_observed_at=None)
        snapshot = shadow.entry_model_snapshot(row, weights)
        self.assertIsNone(snapshot["models"]["A"]["probability"])
        self.assertIsNotNone(snapshot["models"]["B"]["probability"])
        self.assertIsNone(snapshot["models"]["C"]["probability"])


class ShadowWindowTests(unittest.TestCase):
    def test_window_starts_at_december_24_and_requires_settled_grade(self):
        config = lock()
        entries = [
            entry(entry_key="old", tipoff="2026-12-23T23:59:00Z"),
            entry(entry_key="new", tipoff="2026-12-24T00:00:00Z", forecast_at=at(23, 12), observed_at=at(23, 12), opposite_observed_at=at(23, 12), board_fetched_at="2026-12-23T12:05:00Z"),
            entry(entry_key="pending", tipoff="2026-12-26T00:00:00Z"),
        ]
        grades = [
            grade("old", resolved="2026-12-24T03:00:00Z"),
            grade("new", resolved="2026-12-25T03:00:00Z"),
            grade("pending", resolved="2026-12-23T03:00:00Z"),
        ]
        window_entries, window_grades = shadow.select_shadow_window(entries, grades, config)
        self.assertEqual([e["entry_key"] for e in window_entries], ["new", "pending"])
        self.assertEqual([g["entry_key"] for g in window_grades], ["new"])

    def test_dry_run_reports_coverage_without_model_results(self):
        config = lock()
        result = shadow.evaluate_shadow([entry()], [grade()], [event()], config, dry_run=True)
        self.assertEqual(result["status"], "SHADOW_DRY_RUN_OK")
        self.assertEqual(result["coverage"]["entries_in_window"], 1)
        self.assertEqual(result["coverage"]["main_line_entries_in_window"], 1)
        self.assertEqual(result["coverage"]["two_sided_entries_in_window"], 1)
        self.assertEqual(result["coverage"]["pending_entries_in_window"], 0)
        self.assertEqual(result["coverage"]["scoring_rows"], 1)
        self.assertEqual(result["model_results"], {})
        self.assertFalse(result["sufficient_for_shadow_score"])

    def test_waiting_status_when_no_settled_rows(self):
        config = lock()
        before = entry(entry_key="old", tipoff="2026-12-23T23:00:00Z")
        result = shadow.evaluate_shadow([before], [grade("old")], [], config)
        self.assertEqual(result["status"], "SHADOW_WAITING_FOR_SETTLED_ROWS")
        self.assertEqual(result["coverage"]["scoring_rows"], 0)
        self.assertEqual(result["gaps"]["needed_for_minimum"], {"games": 10, "rows": 50})


def sample_rows():
    entries = []
    grades = []
    # 10 NBA games * 5 rows = 50 rows: meets the minimum; includes one under side.
    for g in range(10):
        for i in range(5):
            side = "under" if (g == 0 and i == 0) else "over"
            key = f"nba{g}_{i}"
            entries.append(entry(
                entry_key=key,
                game_id=f"nba{g}",
                provider_event_id=f"e{g}",
                player_id=f"p{g}_{i}",
                player_name="Test Player",
                side=side,
                quote_side=side.title(),
                american_odds=120 if i == 0 else -110,
                opposite_american_odds=-140 if i == 0 else -110,
                win_probability=0.65 if i == 0 else 0.5,
            ))
            grades.append(grade(key, "won" if i == 0 else "lost"))
    return entries, grades, [event(provider_event_id=f"e{g}", commence_time="2026-12-25T00:00:00Z") for g in range(10)]


class ShadowScoringTests(unittest.TestCase):
    def test_minimum_met_scores_a_b_c_on_same_rows_and_entry_price(self):
        entries, grades, events = sample_rows()
        config = lock()
        result = shadow.evaluate_shadow(entries, grades, events, config)
        self.assertTrue(result["minimum_met"])
        self.assertFalse(result["preferred_met"])
        self.assertEqual(result["status"], "SHADOW_MINIMUM_COVERAGE_MET")
        self.assertEqual(result["coverage"]["scoring_rows"], 50)
        self.assertEqual(result["coverage"]["scoring_games"], 10)
        self.assertGreater(result["coverage"]["with_clv"], 0)
        for model in ("A", "B", "C"):
            self.assertTrue(result["model_results"][model]["available"])
            rules = result["model_results"][model]["rules"]
            self.assertIn("primary_top_per_game", rules)
            self.assertIn("secondary_positive_ev", rules)
            overall = rules["primary_top_per_game"]["overall"]
            self.assertEqual(overall["selections"], 10)
            self.assertIn("roi_at_entry_price", overall)
            self.assertIn("clv", overall)
            self.assertIsNotNone(overall["brier"])
            self.assertIsNotNone(overall["log_loss"])

    def test_thin_rows_do_not_report_model_results_and_state_gap(self):
        entries, grades, events = sample_rows()
        result = shadow.evaluate_shadow(entries[:10], grades[:10], events, lock())
        self.assertFalse(result["minimum_met"])
        self.assertEqual(result["status"], "INSUFFICIENT_SHADOW_COVERAGE")
        self.assertEqual(result["model_results"], {})
        self.assertEqual(result["gaps"]["needed_for_minimum"]["rows"], 40)
        self.assertIn("NFL", result["gaps"]["thin_segments"])

    def test_missing_opposite_quote_is_not_scored_for_a_or_c(self):
        entries, grades, events = sample_rows()
        for row in entries[:3]:
            row["opposite_american_odds"] = None
            row["opposite_observed_at"] = None
        result = shadow.evaluate_shadow(entries, grades, events, lock())
        self.assertEqual(result["coverage"]["with_entry_no_vig"], 47)
        self.assertEqual(result["coverage"]["scoring_rows"], 47)
        self.assertEqual(result["coverage"]["missing_entry_no_vig_rows"], 3)
        self.assertFalse(result["minimum_met"])

    def test_changing_outcomes_does_not_change_frozen_weights_or_probabilities(self):
        entries, grades, events = sample_rows()
        changed_grades = [dict(g) for g in grades]
        for g in changed_grades:
            g["grade"] = "lost" if g["grade"] == "won" else "won"
        config = lock()
        original = shadow.evaluate_shadow(entries, grades, events, config)
        changed = shadow.evaluate_shadow(entries, changed_grades, events, config)
        self.assertEqual(original["weights"], changed["weights"])
        self.assertEqual(original["weights"], shadow.shadow_weights(config))
        self.assertNotEqual(
            original["model_results"]["B"]["calibration_all"]["brier"],
            changed["model_results"]["B"]["calibration_all"]["brier"],
        )

    def test_frozen_nfl_weight_one_matches_a_probability(self):
        weights = shadow.shadow_weights(lock())
        row = entry(sport="NFL", american_odds=-110, opposite_american_odds=-110)
        snapshot = shadow.entry_model_snapshot(row, weights)
        self.assertAlmostEqual(snapshot["models"]["C"]["probability"], snapshot["models"]["A"]["probability"], places=9)


if __name__ == "__main__":
    unittest.main()
