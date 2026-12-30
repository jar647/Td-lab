import datetime as dt
import json
import unittest
from pathlib import Path
from unittest import mock

from scripts import propline_forward_entries as entries
from scripts import shadow_capture_schedule as schedule
from scripts.propline_store import UTC

ROOT = Path(__file__).resolve().parents[1]
EASTERN = schedule.EASTERN


class ScheduleGateTests(unittest.TestCase):
    def test_nba_slot_uses_eastern_not_utc_date_and_hour(self):
        # 00:07 UTC on Dec 31 is 19:07 ET on Dec 30 (winter EST).
        now = dt.datetime(2026, 12, 31, 0, 7, tzinfo=UTC)
        result = schedule.gate("schedule", now, set())
        self.assertTrue(result["run"])
        self.assertEqual(result["sports"], "NBA")
        self.assertEqual(result["eastern_date"], "2026-12-30")
        self.assertEqual(result["eastern_time"], "19:07 ET")

    def test_nba_slot_tracks_daylight_saving_time(self):
        winter = dt.datetime(2026, 12, 30, 19, 7, tzinfo=EASTERN)
        summer = dt.datetime(2026, 7, 15, 19, 7, tzinfo=EASTERN)
        self.assertEqual(schedule.slot_sports(winter, set())[0], ["NBA"])
        self.assertEqual(schedule.slot_sports(summer, set())[0], ["NBA"])
        # 20:07 EDT is an NBA slot; 22:07 EDT is the late catch-up slot.
        evening = dt.datetime(2026, 7, 16, 0, 7, tzinfo=UTC)
        self.assertEqual(schedule.slot_sports(evening, set())[0], ["NBA"])
        late = dt.datetime(2026, 7, 16, 2, 7, tzinfo=UTC)
        sports, detail = schedule.slot_sports(late, set())
        self.assertEqual(sports, ["NBA"])
        self.assertIn("nba_catchup_slot", detail["reasons"])

    def test_expanded_slots_have_more_nba_and_nfl_capture_hours(self):
        self.assertEqual(len(schedule.NBA_SLOT_HOURS), 14)
        self.assertEqual(schedule.NBA_SLOT_HOURS, tuple(range(8, 22)))
        self.assertEqual(len(schedule.NFL_PREGAME_HOURS), 4)
        self.assertEqual(len(schedule.NFL_GAMEDAY_HOURS), 14)
        game_day = dt.date(2026, 12, 27)
        for hour in range(8, 22):
            now = dt.datetime(2026, 12, 27, hour, 7, tzinfo=EASTERN)
            self.assertEqual(schedule.slot_sports(now, set())[0], ["NBA"])
            sports, detail = schedule.slot_sports(now, {game_day})
            self.assertEqual(sports, ["NBA", "NFL"])
            self.assertIn("nfl_eastern_game_day", detail["reasons"])
        self.assertEqual(schedule.slot_sports(dt.datetime(2026, 12, 27, 7, 7, tzinfo=EASTERN), {game_day})[0], [])
        late_sports, late_detail = schedule.slot_sports(dt.datetime(2026, 12, 27, 22, 7, tzinfo=EASTERN), {game_day})
        self.assertEqual(late_sports, ["NBA"])
        self.assertIn("nba_catchup_slot", late_detail["reasons"])
        self.assertEqual(len(schedule.NBA_CATCHUP_HOURS), 1)
        self.assertTrue(schedule.gate("schedule", dt.datetime(2026, 12, 27, 22, 7, tzinfo=EASTERN), set())["catchup"])
        day_before = dt.datetime(2026, 12, 26, 10, 7, tzinfo=EASTERN)
        sports, detail = schedule.slot_sports(day_before, {game_day})
        self.assertEqual(sports, ["NBA", "NFL"])
        self.assertIn("nfl_day_before_game", detail["reasons"])
        self.assertEqual(schedule.slot_sports(dt.datetime(2026, 12, 26, 11, 7, tzinfo=EASTERN), {game_day})[0], ["NBA"])
        thursday = dt.datetime(2026, 12, 24, 18, 7, tzinfo=EASTERN)
        friday_game = dt.date(2026, 12, 25)
        self.assertEqual(schedule.slot_sports(thursday, set())[0], ["NBA"])
        self.assertIn("NFL", schedule.slot_sports(thursday, {friday_game})[0])

    def test_nfl_game_dates_convert_late_west_coast_kickoff_to_eastern_date(self):
        with mock.patch.object(schedule, "Path") as path_cls:
            path_cls.return_value.read_text.return_value = json.dumps({"games": [
                {"game_id": "1", "kickoff_at": "2026-12-25T01:15:00+00:00"},
                {"game_id": "2", "kickoff_at": "2026-12-28T01:20:00+00:00"},
            ]})
            self.assertEqual(schedule.nfl_game_dates(), {dt.date(2026, 12, 24), dt.date(2026, 12, 27)})

    def test_monday_night_after_sunday_is_monday_eastern(self):
        with mock.patch.object(schedule, "Path") as path_cls:
            path_cls.return_value.read_text.return_value = json.dumps({"games": [
                {"game_id": "1", "kickoff_at": "2026-12-28T01:20:00+00:00"},
            ]})
            dates = schedule.nfl_game_dates()
        self.assertIn(dt.date(2026, 12, 27), dates)
        self.assertNotIn(dt.date(2026, 12, 28), dates)

    def test_manual_dispatch_runs_both_sports_and_reports_future_slots(self):
        manual = schedule.gate("workflow_dispatch", dt.datetime(2026, 12, 27, 5, 0, tzinfo=EASTERN), set())
        self.assertTrue(manual["run"])
        self.assertEqual(manual["sports"], "NBA,NFL")
        self.assertTrue(manual["catchup"])
        upcoming = schedule.next_slots(dt.datetime(2026, 12, 27, 6, 0, tzinfo=EASTERN), {dt.date(2026, 12, 27)}, limit=5)
        self.assertTrue(upcoming)
        for slot in upcoming:
            self.assertTrue(slot["at"].endswith("-05:00") or slot["at"].endswith("-04:00"))
            self.assertTrue(slot["at"].endswith(":07:00-05:00") or slot["at"].endswith(":07:00-04:00"))


class ShadowTargetGuardTests(unittest.TestCase):
    def setUp(self):
        self.now = dt.datetime(2026, 12, 27, 18, 0, tzinfo=UTC)
        self.future = (self.now + dt.timedelta(hours=2)).isoformat()
        self.past = (self.now - dt.timedelta(minutes=1)).isoformat()

    def test_sports_filter_and_future_start_guard(self):
        events = [
            {"sport": "basketball_nba", "provider_event_id": "nba-1", "commence_time": self.future, "fetched_at": self.now.isoformat()},
            {"sport": "football_nfl", "provider_event_id": "nfl-1", "commence_time": self.future, "fetched_at": self.now.isoformat()},
            {"sport": "basketball_nba", "provider_event_id": "nba-started", "commence_time": self.past, "fetched_at": self.now.isoformat()},
        ]
        with mock.patch.object(entries, "current_events", return_value=events), \
             mock.patch.object(entries, "load_shadow_games", return_value={}), \
             mock.patch.object(entries, "read_quotes", return_value=[]), \
             mock.patch.object(entries, "shadow_fixture", return_value=[("NBA", "nba-game")]):
            targets, counts = entries.shadow_mainline_targets(None, {}, self.now, sports=["NBA"])
        self.assertEqual(targets, [])
        self.assertEqual(counts.get("sport_not_scheduled"), 1)
        self.assertEqual(counts.get("event_started_or_missing_start"), 1)
        self.assertEqual(counts.get("event_without_quotes"), 1)

    def test_stale_board_snapshot_skips_new_slot_targets(self):
        stale = (self.now - dt.timedelta(minutes=16)).isoformat()
        class Store:
            def _request(self, path):
                if path.startswith("prop_shop_odds_board_manifest?"):
                    return [{"sport": "basketball_nba", "fetched_at": stale, "quote_count": 10, "chunk_count": 1}]
                raise AssertionError(path)
        targets, counts = entries.shadow_mainline_targets(Store(), {}, self.now, sports=["NBA"])
        self.assertEqual(targets, [])
        self.assertEqual(counts["board_events"], 0)

    def test_targets_include_eastern_start_fields(self):
        event = {"sport": "basketball_nba", "provider_event_id": "nba-1", "commence_time": self.future,
                 "fetched_at": self.now.isoformat(), "home": "A", "away": "B"}
        BOARD = self.now - dt.timedelta(minutes=2)
        SEEN = self.now - dt.timedelta(minutes=3)
        quote = {"provider_event_id": "nba-1", "provider_market": "player_points", "player_name": "Player One",
                 "side": "Over", "line": 20.5, "line_type": "main", "american_odds": -110,
                 "observed_at": SEEN.isoformat(), "commence_time": self.future}
        other = dict(quote, side="Under", american_odds=-110)
        with mock.patch.object(entries, "current_events", return_value=[event]), \
             mock.patch.object(entries, "load_shadow_games", return_value={}), \
             mock.patch.object(entries, "read_quotes", return_value=[quote, other]), \
             mock.patch.object(entries, "shadow_fixture", return_value=[("NBA", "nba-game")]):
            targets, counts = entries.shadow_mainline_targets(None, {}, self.now, sports=["NBA"])
        self.assertEqual(len(targets), 1)
        self.assertEqual(targets[0]["easternDate"], "2026-12-27")
        self.assertTrue(targets[0]["easternStart"].endswith("-05:00"))
        self.assertEqual(counts["main_line_targets"], 1)


class ShadowNaturalIdentityTests(unittest.TestCase):
    def setUp(self):
        self.now = dt.datetime(2026, 12, 27, 18, 0, tzinfo=UTC)
        self.capture = self.now - dt.timedelta(minutes=8)
        self.seen = self.now - dt.timedelta(minutes=3)
        self.board = self.now - dt.timedelta(minutes=2)
        self.start = self.now + dt.timedelta(hours=3)
        self.quotes = [
            {"provider_event_id": "123", "provider_market": "player_reception_yds", "player_name": "Player One Jr",
             "side": "Over", "line": 49.5, "line_type": "main", "american_odds": -115,
             "observed_at": self.seen.isoformat(), "commence_time": self.start.isoformat()},
            {"provider_event_id": "123", "provider_market": "player_reception_yds", "player_name": "Player One Jr",
             "side": "Under", "line": 49.5, "line_type": "main", "american_odds": 105,
             "observed_at": self.seen.isoformat(), "commence_time": self.start.isoformat()},
        ]
        self.generated = {"sport": "NFL", "gameId": "2026_14_DAL_LA", "playerId": "7", "player": "Player One Jr.",
            "modelVersion": "shadow-mainline-nfl-v1", "market": "rec_yds", "side": "over", "line": 49.5,
            "probability": .55, "pushProbability": 0, "score": 85, "eligible": True, "reviewRequired": False,
            "capturedAt": self.capture.isoformat(), "startsAt": self.start.isoformat(), "projection": 52.0}

    def store(self, existing):
        board, quotes, start = self.board, self.quotes, self.start
        class FakeStore:
            def __init__(self):
                self.writes = []
            def _request(self, path, data=None, **kw):
                if data:
                    self.writes.extend(data)
                    return [{"entry_key": r["entry_key"]} for r in data]
                if path.startswith("prop_shop_odds_forward_entries?"):
                    return existing
                if path.startswith("prop_shop_odds_board_manifest?"):
                    if "select=sport,fetched_at,quote_count,chunk_count" in path:
                        return [{"sport": "football_nfl", "fetched_at": board.isoformat(), "quote_count": 2, "chunk_count": 1}]
                    return [{"fetched_at": board.isoformat()}]
                if path.startswith("prop_shop_odds_board_chunks?"):
                    if "chunk_index=eq.0" in path and "select=provider_event_id" in path:
                        return [{"provider_event_id": "123", "home": "Los Angeles Rams", "away": "Dallas Cowboys",
                                 "commence_time": start.isoformat()}]
                    return [{"chunk_index": 0, "markets": quotes, "quote_count": 2}]
                raise AssertionError(path)
        return FakeStore()

    def test_existing_natural_shadow_row_blocks_new_entry_key(self):
        existing = [{"entry_key": "different-key", "provider_event_id": "123", "provider_market": "player_reception_yds",
                     "player_id": "7", "line": 49.5, "model_version": "shadow-mainline-nfl-v1", "sport": "NFL"}]
        s = self.store(existing)
        report = entries.capture_shadow_generated(s, [self.generated], {}, self.now)
        self.assertEqual(s.writes, [])
        self.assertEqual(report.get("previously_frozen_shadow_identity"), 1)

    def test_opposite_side_same_event_market_player_line_is_also_deduplicated(self):
        existing = [{"entry_key": "different-key", "provider_event_id": "123", "provider_market": "player_reception_yds",
                     "player_id": "7", "line": 49.5, "model_version": "shadow-mainline-nfl-v1", "sport": "NFL"}]
        s = self.store(existing)
        opposite = dict(self.generated, side="under")
        report = entries.capture_shadow_generated(s, [self.generated, opposite], {}, self.now)
        self.assertEqual(s.writes, [])
        self.assertEqual(report.get("previously_frozen_shadow_identity"), 2)

    def test_new_capture_slot_prevents_duplicate_from_earlier_slot(self):
        first = self.store([])
        first_report = entries.capture_shadow_generated(first, [self.generated], {}, self.now)
        self.assertEqual(first_report["recorded"], 1)
        self.assertEqual(len(first.writes), 1)
        later = self.store(first.writes)
        duplicate = dict(self.generated, side="under")
        later_report = entries.capture_shadow_generated(later, [duplicate], {}, self.now)
        self.assertEqual(later.writes, [])
        self.assertEqual(later_report.get("previously_frozen_shadow_identity"), 1)

    def test_capture_skips_new_slot_when_board_snapshot_is_stale(self):
        stale = (self.now - dt.timedelta(minutes=16)).isoformat()
        class StaleStore:
            def __init__(self):
                self.writes = []
            def _request(self, path, data=None, **kw):
                if data:
                    self.writes.extend(data)
                    return [{"entry_key": r["entry_key"]} for r in data]
                if path.startswith("prop_shop_odds_forward_entries?"):
                    return []
                if path.startswith("prop_shop_odds_board_manifest?"):
                    return [{"sport": "football_nfl", "fetched_at": stale, "quote_count": 2, "chunk_count": 1}]
                raise AssertionError(path)
        store = StaleStore()
        report = entries.capture_shadow_generated(store, [self.generated], {}, self.now, wait_seconds=0)
        self.assertEqual(store.writes, [])
        self.assertEqual(report.get("recorded", 0), 0)


class WorkflowAndMigrationTests(unittest.TestCase):
    def test_shadow_workflow_schedule_gate_concurrency_and_forward_grade_trigger(self):
        shadow = (ROOT / ".github/workflows/betting-opportunity-shadow-capture.yml").read_text()
        self.assertIn("cron: '7 * * * *'", shadow)
        self.assertIn("group: betting-opportunity-shadow-capture", shadow)
        self.assertIn("schedule-gate", shadow)
        self.assertIn("--sports", shadow)
        self.assertIn("if: always()", shadow)
        self.assertIn("id: fresh_targets", shadow)
        self.assertIn("has_targets", shadow)
        self.assertEqual(shadow.count("steps.fresh_targets.outputs.has_targets == 'true'"), 2)
        self.assertIn("scripts.scheduled_catchup", shadow)
        self.assertIn("--shadow-before", shadow)
        self.assertIn("--shadow-after", shadow)
        self.assertIn("catchup: ${{ steps.gate.outputs.catchup }}", shadow)
        self.assertNotIn("propline_store", shadow)
        evidence = (ROOT / ".github/workflows/propline-forward-evidence.yml").read_text()
        self.assertIn("'Betting opportunity shadow main-line capture (research)'", evidence)
        self.assertIn("always() &&", evidence)
        self.assertNotIn("contains(fromJSON('[\"PropLine private historical capture\",\"Betting opportunity shadow main-line capture (research)\"]')", evidence)
        self.assertEqual(evidence.count("github.event.schedule == '23 10 * * *'"), 2)
        self.assertEqual(evidence.count("github.event_name != 'workflow_run' && github.event_name != 'schedule'"), 2)
        self.assertIn("workflows: ['PropLine private odds refresh', 'Daily recommendation capture and results', 'PropLine private historical capture', 'Betting opportunity shadow main-line capture (research)']", evidence)
        self.assertIn("propline_forward_grades --catchup", evidence)
        weekly = (ROOT / ".github/workflows/betting-opportunity-shadow.yml").read_text()
        self.assertIn("propline_forward_grades --catchup", weekly)
        self.assertIn("WEEKLY_REPORT_CATCHUP", weekly)

    def test_constraint_migration_keeps_old_values_and_adds_scheduled_values(self):
        sql = (ROOT / "supabase/migrations/20261227193000_prop_shop_game_forward_assist_scope_scheduled.sql").read_text()
        self.assertIn("drop constraint if exists game_forward_assist_scope", sql)
        self.assertIn("add constraint game_forward_assist_scope", sql)
        self.assertIn("cohort in ('interactive', 'scheduled_primary')", sql)
        self.assertIn("'VERIFIED_FORECAST_FORWARD_EXACT_QUOTE'", sql)
        self.assertIn("'SCHEDULED_FULL_SCALE_FORECAST_FORWARD_EXACT_QUOTE'", sql)
        self.assertIn("sport = 'NFL'", sql)
        self.assertIn("market = 'spreads'", sql)
        self.assertIn("'RESEARCH_ONLY'", sql)

    def test_shadow_idempotency_migration_has_natural_unique_index(self):
        sql = (ROOT / "supabase/migrations/20261227192500_prop_shop_forward_entries_shadow_idempotency.sql").read_text()
        self.assertIn("create unique index if not exists", sql)
        for column in ("sport", "provider_event_id", "provider_market", "player_id", "line", "model_version"):
            self.assertIn(column, sql)
        self.assertIn("where model_version like 'shadow-mainline-%'", sql)


if __name__ == "__main__":
    unittest.main()
