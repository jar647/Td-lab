import datetime as dt
import unittest

from scripts import betting_opportunity_older as older
from scripts import betting_opportunity_backtest as bt


def kickoff(day=10):
    return dt.datetime(2026, 12, day, 0, 0, tzinfo=dt.timezone.utc).isoformat().replace("+00:00", "Z")


def quote(side="Over", price=-110, line_type="main", line=20.5):
    return {
        "market": "player_points",
        "player": "Player, Test",
        "side": side,
        "line": line,
        "line_type": line_type,
        "price": price,
        "closing_at": "2026-12-09T23:40:00Z",
        "closing_last_seen_at": "2026-12-09T23:50:00Z",
        "is_stale": False,
    }


def grade(side="Over", result="won"):
    return {
        "market": "player_points",
        "player": "Player, Test",
        "side": side,
        "line": 20.5,
        "line_type": "main",
        "grade": result,
        "resolved_at": "2026-12-10T02:00:00Z",
    }


def event(**overrides):
    row = {
        "sport": "basketball_nba",
        "provider_event_id": "e1",
        "home": "Home Team",
        "away": "Away Team",
        "commence_time": kickoff(),
        "closing": [quote(), quote(side="Under")],
        "grades": [grade(), grade(side="Under")],
    }
    row.update(overrides)
    return row


class OlderBaselineTests(unittest.TestCase):
    def test_baseline_builds_both_sides_without_forecasts(self):
        rows, counts = older.build_closing_baseline_rows(
            [event()],
            start="2026-12-09T00:00:00Z",
            end="2026-12-11T00:00:00Z",
        )
        self.assertEqual(len(rows), 2)
        self.assertEqual(counts["paired_props"], 1)
        self.assertEqual({row["side"] for row in rows}, {"over", "under"})
        self.assertTrue(all(row["p_b"] is None for row in rows))
        self.assertAlmostEqual(rows[0]["p_a"], 0.5, places=9)
        report = bt.model_report(rows, {})
        self.assertTrue(report["A"]["available"])
        self.assertFalse(report["B"]["available"])
        self.assertFalse(report["C"]["available"])

    def test_baseline_requires_main_line_pair_and_window(self):
        alternate = event(closing=[quote(line_type="alternate"), quote(side="Under", line_type="alternate")])
        rows, counts = older.build_closing_baseline_rows([alternate])
        self.assertEqual(rows, [])
        self.assertGreaterEqual(counts.get("non_main_quote", 0), 2)
        rows, counts = older.build_closing_baseline_rows(
            [event()],
            start="2026-12-11T00:00:00Z",
            end="2026-12-12T00:00:00Z",
        )
        self.assertEqual(rows, [])
        self.assertEqual(counts["outside_window"], 1)

    def test_windows_split_and_entry_breakdown_is_aggregate(self):
        windows = older.split_date_windows("2026-11-01", "2026-12-17")
        self.assertEqual(windows[0], ("2026-11-01", "2026-11-07"))
        self.assertEqual(windows[-1], ("2026-12-13", "2026-12-17"))
        breakdown = older.forward_entry_breakdown([
            {"sport": "NBA", "quote_line_type": "alternate", "market": "points", "side": "over", "opposite_american_odds": None, "tipoff": "2026-12-24T00:00:00Z"},
            {"sport": "NFL", "quote_line_type": "main", "market": "pass_yds", "side": "under", "opposite_american_odds": -110, "tipoff": "2026-12-25T00:00:00Z"},
        ])
        self.assertEqual(breakdown["by_quote_line_type"], {"alternate": 1, "main": 1})
        self.assertEqual(breakdown["by_sport_line_type"]["NBA"]["alternate"], 1)
        self.assertNotIn("american_odds", breakdown)

    def test_call_cap_is_enforced_before_pull(self):
        _, summary = older.fetch_older_propline_events(
            "key",
            8,
            "2026-11-01",
            "2026-12-17",
            601,
        )
        self.assertEqual(summary["stopped_reason"], "invalid_call_cap")
        self.assertEqual(summary["calls_used"], 0)


if __name__ == "__main__":
    unittest.main()
