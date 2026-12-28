import datetime as dt
import json
import unittest
from unittest import mock

from scripts import scheduled_catchup as catchup
from scripts.propline_forward_entries import make_entry
from scripts.propline_forward_grades import catchup_grades
from scripts.propline_store import UTC
from tests.test_propline_forward_entries import BOARD, NOW, START, eligible, event, quote
from tests.test_propline_forward_grades import END, fixture

DAY = dt.datetime(2026, 12, 28, 3, 0, tzinfo=UTC)  # Dec 27 22:00 ET


def game(gid, tip, status="STATUS_FINAL"):
    return {"id": gid, "date": tip.isoformat(), "status": status}


class ShadowCatchupTests(unittest.TestCase):
    def test_summary_reports_started_games_without_shadow_and_missing_slots(self):
        entries = [{
            "entry_key": "k1", "sport": "NBA", "model_version": "shadow-mainline-nba-v1",
            "game_id": "g1", "tipoff": "2026-12-27T23:30:00+00:00",
            "recorded_at": "2026-12-27T18:30:00+00:00",
        }]
        games = {
            "g1": game("g1", dt.datetime(2026, 12, 27, 23, 30, tzinfo=UTC)),
            "g2": game("g2", dt.datetime(2026, 12, 27, 20, 0, tzinfo=UTC)),
            "g3": game("g3", dt.datetime(2026, 12, 28, 1, 0, tzinfo=UTC), "STATUS_SCHEDULED"),
        }
        summary = catchup.summarize_shadow(entries, games, DAY)
        self.assertEqual(summary["started_games_last_48h"], 2)
        self.assertEqual(summary["started_games_with_shadow"], 1)
        self.assertEqual(summary["started_games_without_shadow"], 1)
        self.assertEqual(summary["today_started_without_shadow"], 1)
        self.assertIn(13, summary["today_slots_with_recorded_entry"])
        self.assertIn(14, summary["today_slots_without_recorded_entry"])
        self.assertNotIn(22, summary["today_expected_slots"])

    def test_compare_reports_fill_for_manual_catchup_and_no_duplicates(self):
        entry = {
            "entry_key": "new", "sport": "NBA", "model_version": "shadow-mainline-nba-v1",
            "game_id": "g3", "tipoff": "2026-12-28T01:00:00+00:00",
            "recorded_at": DAY.isoformat(),
        }
        games = {"g3": game("g3", dt.datetime(2026, 12, 28, 1, 0, tzinfo=UTC), "STATUS_SCHEDULED")}
        with mock.patch.object(catchup, "_shadow_entries", return_value=[entry]), \
                mock.patch.object(catchup, "_nba_games", return_value=games):
            filled = catchup.compare_shadow({"entry_keys": []}, object(), DAY, "workflow_dispatch", "true")
            self.assertEqual(filled["new_entries"], 1)
            self.assertTrue(any(line.startswith("SHADOW_CATCHUP_FILLED:") for line in filled["lines"]))
            repeat = catchup.compare_shadow({"entry_keys": ["new"]}, object(), DAY, "workflow_dispatch", "true")
            self.assertEqual(repeat["new_entries"], 0)
            self.assertFalse(any(line.startswith("SHADOW_CATCHUP_FILLED:") for line in repeat["lines"]))

    def test_unrecoverable_line_appears_for_started_game_without_entry(self):
        games = {"old": game("old", DAY - dt.timedelta(hours=2))}
        with mock.patch.object(catchup, "_shadow_entries", return_value=[]), \
                mock.patch.object(catchup, "_nba_games", return_value=games):
            result = catchup.compare_shadow({}, object(), DAY, "schedule", "false")
        self.assertTrue(any(line.startswith("SHADOW_SLOT_UNRECOVERABLE:") for line in result["lines"]))


class GradeCatchupTests(unittest.TestCase):
    def test_catchup_fills_once_and_does_not_double_grade(self):
        entry = make_entry(eligible(), event(), [quote()], BOARD, NOW)[0]
        entry["model_version"] = "shadow-mainline-nfl-v1"
        now = END + dt.timedelta(hours=1)

        class Store:
            def __init__(self):
                self.receipts = []
                self.writes = []

            def _request(self, path, data=None, **kw):
                if data is not None:
                    assert kw.get("ignore_duplicates") is True
                    fresh = [r for r in data if r["entry_key"] not in {x["entry_key"] for x in self.receipts}]
                    self.receipts.extend(fresh)
                    self.writes.extend(fresh)
                    return fresh
                if path.startswith("prop_shop_odds_forward_entries?"):
                    return [entry]
                if path.startswith("prop_shop_odds_forward_grades?"):
                    return list(self.receipts)
                if path.startswith("prop_shop_odds_history_events?"):
                    return [fixture()]
                raise AssertionError(path)

        store = Store()
        first = catchup_grades(store, rows=[], now=now)
        self.assertEqual(first["new_grades"], 1)
        self.assertEqual(first["recent_grades_recovered"], 1)
        self.assertEqual(first["recent_pending_after"], 0)
        second = catchup_grades(store, rows=[], now=now)
        self.assertEqual(second["new_grades"], 0)
        self.assertEqual(second["recent_grades_recovered"], 0)
        self.assertEqual(len(store.writes), 1)


class HistoryCatchupTests(unittest.TestCase):
    def _payload(self, outcome):
        return {"status": "final", "bookmakers": [{"key": "hardrock", "markets": [{"key": "player_points", "line_type": "main", "outcomes": [outcome]}]}]}

    def test_collect_reports_recent_saved_and_remaining_due_to_cap(self):
        scores = [{"id": str(i), "commence_time": (NOW - dt.timedelta(hours=i + 1)).isoformat(),
                   "status": "final", "home_team": "Home", "away_team": "Away"} for i in range(1, 4)]
        closing_at = (NOW - dt.timedelta(hours=4)).isoformat()
        resolved_at = (NOW - dt.timedelta(minutes=30)).isoformat()

        class Store:
            def _request(self, path, data=None, upsert=False):
                if data is not None:
                    return None
                return []

        class API:
            def get(self, path, **params):
                if path.endswith("/scores"):
                    return scores if "basketball_nba" in path else []
                if path.endswith("/odds/closing"):
                    return self._payload_for("closing")
                if path.endswith("/results"):
                    return self._payload_for("results")
                raise AssertionError(path)

            def _payload_for(self, kind):
                if kind == "closing":
                    outcome = {"price": -115, "point": 23.5, "name": "Over", "description": "Test Player",
                               "closing_at": closing_at, "closing_last_seen_at": closing_at}
                else:
                    outcome = {"resolution": "won", "actual_value": 26, "point": 23.5, "name": "Over",
                               "description": "Test Player", "resolved_at": resolved_at}
                return catchup_test_payload(outcome)

        report = list(catchup_history_collect(Store(), API()))
        nba = report[0]
        self.assertEqual(nba["recent_unseen"], 3)
        self.assertEqual(nba["recent_saved"], 1)
        self.assertEqual(nba["recent_remaining"], 2)


def catchup_test_payload(outcome):
    return {"status": "final", "bookmakers": [{"key": "hardrock", "markets": [{"key": "player_points", "line_type": "main", "outcomes": [outcome]}]}]}


def catchup_history_collect(store, api):
    from scripts.propline_history import collect
    return collect(store, api, per_sport=1, now=NOW)


if __name__ == "__main__":
    unittest.main()
