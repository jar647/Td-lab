import copy
import datetime as dt
import unittest

from scripts import betting_opportunity_backtest as bt
from scripts.betting_opportunity_research import (
    MAX_REPORT_PROPLINE_CALLS,
    parse_window,
    report_call_cap,
    select_final_events,
)


def kickoff(day=10, hour=0):
    return dt.datetime(2026, 12, day, hour, 0, tzinfo=dt.timezone.utc).isoformat().replace("+00:00", "Z")


def quote(player="Player, Test", side="Over", line=20.5, price=-110, line_type="main",
          closed="2026-12-09T23:40:00Z", seen="2026-12-09T23:50:00Z", stale=False, market="player_points"):
    return {
        "market": market,
        "player": player,
        "side": side,
        "line": line,
        "line_type": line_type,
        "price": price,
        "closing_at": closed,
        "closing_last_seen_at": seen,
        "is_stale": stale,
    }


def grade(player="Player, Test", side="Over", line=20.5, result="won", resolved="2026-12-10T02:00:00Z", market="player_points"):
    return {
        "market": market,
        "player": player,
        "side": side,
        "line": line,
        "line_type": "main",
        "grade": result,
        "resolved_at": resolved,
    }


def event(quotes=None, grades=None, provider_sport="basketball_nba", eid="e1", home="Home Team", away="Away Team", start=None):
    return {
        "sport": provider_sport,
        "provider_event_id": eid,
        "home": home,
        "away": away,
        "commence_time": start or kickoff(),
        "closing": quotes if quotes is not None else [quote(), quote(side="Under")],
        "grades": grades if grades is not None else [grade()],
    }


def frozen_row(**overrides):
    row = {
        "id": "f1",
        "sport": "NBA",
        "gameId": "1",
        "playerId": "p1",
        "player": "Test Player",
        "market": "points",
        "side": "over",
        "line": 20.5,
        "startsAt": "2026-12-10T00:00:00Z",
        "capturedAt": "2026-12-09T12:00:00Z",
        "modelVersion": "test-model-v1",
        "eligible": True,
        "reviewRequired": False,
        "score": 85,
        "probability": 0.6,
        "pushProbability": 0,
        "outcome": {"status": "win", "actual": 25},
    }
    row.update(overrides)
    return row


def paired_row(**overrides):
    row = {
        "sport": "NBA",
        "gameId": "g1",
        "gameKey": "NBA:g1",
        "playerId": "p1",
        "player": "testplayer",
        "market": "points",
        "side": "over",
        "direction": "over",
        "line": 20.5,
        "modelVersion": "m1",
        "capturedAt": "2026-12-09T12:00:00Z",
        "kickoff": kickoff(10),
        "outcome": "win",
        "pushProbability": 0.0,
        "p_a": 0.5,
        "p_b": 0.6,
        "recordedPrice": 100,
        "priceSource": "closing",
    }
    row.update(overrides)
    return row


def lock():
    return {
        "holdout_start": "2026-12-17T00:00:00Z",
        "holdout_end": "2026-12-22T00:00:00Z",
    }


class OddsAndNoVigTests(unittest.TestCase):
    def test_no_vig_pair_removes_margin(self):
        fair = bt.no_vig_pair(-110, -110)
        self.assertAlmostEqual(fair["no_vig_side"], 0.5, places=9)
        self.assertAlmostEqual(fair["overround"], 2 * (110 / 210) - 1, places=9)

    def test_no_vig_pair_asymmetric_and_decimal(self):
        fair = bt.no_vig_pair(150, -170)
        self.assertAlmostEqual(bt.decimal_odds(150), 2.5)
        self.assertAlmostEqual(bt.decimal_odds(-170), 1 + 100 / 170)
        self.assertAlmostEqual(fair["no_vig_side"] + fair["no_vig_opposite"], 1.0, places=9)
        self.assertGreater(fair["overround"], 0)

    def test_invalid_odds_rejected(self):
        for bad in (None, 99, -99, 0, 100001, True, 110.0, "110"):
            with self.assertRaises(ValueError):
                bt.implied(bad)
        with self.assertRaises(ValueError):
            bt.no_vig_pair(-110, None)

    def test_expected_return_with_push(self):
        # 60% decisive win chance, 10% push, +100 price -> 0.9 * (0.6*2 - 1) = 0.18
        self.assertAlmostEqual(bt.expected_return(0.6, 0.1, 100), 0.18, places=9)
        # A convention: zero push for EV ranking.
        self.assertAlmostEqual(bt.expected_return(0.5, 0.0, -110), 0.5 * (1 + 100 / 110) - 1, places=9)


class MissingPriceAndLineChangeTests(unittest.TestCase):
    def setUp(self):
        self.k = bt.stamp(kickoff())
        self.cap = bt.stamp("2026-12-09T12:00:00Z")
        self.identity = ("points", "testplayer", "over", 20.5)

    def test_exact_main_line_pair(self):
        pair, reason = bt.closing_pair(event(), "basketball_nba", self.identity, self.k, self.cap)
        self.assertIsNone(reason)
        self.assertEqual(pair["price"], -110)
        self.assertEqual(pair["opposite_price"], -110)
        self.assertAlmostEqual(pair["no_vig_side"], 0.5)

    def test_missing_opposite_price_is_never_filled(self):
        pair, reason = bt.closing_pair(event(quotes=[quote()]), "basketball_nba", self.identity, self.k, self.cap)
        self.assertIsNone(pair)
        self.assertEqual(reason, "missing_opposite_price")

    def test_missing_target_price(self):
        pair, reason = bt.closing_pair(event(quotes=[quote(side="Under")]), "basketball_nba", self.identity, self.k, self.cap)
        self.assertIsNone(pair)
        self.assertEqual(reason, "missing_price")

    def test_line_changed_on_opposite_side_excluded(self):
        quotes = [quote(), quote(side="Under", line=21.5)]
        pair, reason = bt.closing_pair(event(quotes=quotes), "basketball_nba", self.identity, self.k, self.cap)
        self.assertIsNone(pair)
        self.assertEqual(reason, "missing_opposite_price")

    def test_line_changed_on_target_side_excluded(self):
        quotes = [quote(line=21.5), quote(side="Under")]
        pair, reason = bt.closing_pair(event(quotes=quotes), "basketball_nba", self.identity, self.k, self.cap)
        self.assertIsNone(pair)
        self.assertEqual(reason, "missing_price")

    def test_alternate_line_type_excluded(self):
        quotes = [quote(line_type="alternate"), quote(side="Under")]
        pair, reason = bt.closing_pair(event(quotes=quotes), "basketball_nba", self.identity, self.k, self.cap)
        self.assertIsNone(pair)
        self.assertEqual(reason, "missing_price")

    def test_stale_quote_excluded(self):
        quotes = [quote(stale=True), quote(side="Under")]
        pair, reason = bt.closing_pair(event(quotes=quotes), "basketball_nba", self.identity, self.k, self.cap)
        self.assertIsNone(pair)
        self.assertEqual(reason, "missing_price")

    def test_ambiguous_latest_price_excluded(self):
        quotes = [quote(), quote(side="Under"), quote(side="Under", price=-120)]
        pair, reason = bt.closing_pair(event(quotes=quotes), "basketball_nba", self.identity, self.k, self.cap)
        self.assertIsNone(pair)
        self.assertEqual(reason, "ambiguous_price")

    def test_quote_before_forecast_or_too_old_excluded(self):
        old_closed = quote(closed="2026-12-09T11:59:00Z", seen="2026-12-09T12:01:00Z")
        quotes = [old_closed, quote(side="Under")]
        pair, reason = bt.closing_pair(event(quotes=quotes), "basketball_nba", self.identity, self.k, self.cap)
        self.assertIsNone(pair)
        self.assertEqual(reason, "missing_price")
        quotes = [quote(closed="2026-12-09T23:00:00Z", seen="2026-12-09T23:10:00Z"), quote(side="Under")]
        pair, reason = bt.closing_pair(event(quotes=quotes), "basketball_nba", self.identity, self.k, self.cap)
        self.assertIsNone(pair)
        self.assertEqual(reason, "missing_price")


class PushAndGradingTests(unittest.TestCase):
    def test_push_settles_zero_in_roi(self):
        rows = bt.add_predictions([
            paired_row(outcome="push", recordedPrice=-110),
            paired_row(playerId="p2", gameId="g2", gameKey="NBA:g2", outcome="win", recordedPrice=100),
            paired_row(playerId="p3", gameId="g3", gameKey="NBA:g3", outcome="win", recordedPrice=100),
        ], {"NBA": {"weight": 0.5}})
        metrics = bt.selection_metrics(rows, "B")
        self.assertEqual(metrics["pushes"], 1)
        self.assertEqual(metrics["wins"], 2)
        self.assertEqual(metrics["losses"], 0)
        self.assertAlmostEqual(metrics["profit_units"], 2.0, places=9)
        self.assertAlmostEqual(metrics["roi_at_recorded_price"], 2.0 / 3, places=6)

    def test_push_rows_excluded_from_calibration(self):
        rows = bt.add_predictions([
            paired_row(outcome="push"),
            paired_row(playerId="p2", gameId="g2", gameKey="NBA:g2", outcome="win", p_b=0.8),
        ], {"NBA": {"weight": 0.5}})
        cal = bt.calibration_metrics(rows, "B")
        self.assertEqual(cal["rows"], 1)
        self.assertEqual(cal["games"], 1)
        self.assertAlmostEqual(cal["brier"], (0.8 - 1.0) ** 2, places=6)

    def test_provider_grade_must_agree_and_resolve_after_kickoff(self):
        k = bt.stamp(kickoff())
        identity = ("points", "testplayer", "over", 20.5)
        self.assertEqual(bt.event_grade(event(), "basketball_nba", identity, k), "win")
        bad = event(grades=[grade(result="lost")])
        self.assertEqual(bt.event_grade(bad, "basketball_nba", identity, k), "loss")
        missing = event(grades=[grade(resolved="2026-12-09T23:59:00Z")])
        self.assertIsNone(bt.event_grade(missing, "basketball_nba", identity, k))
        disagree = bt.build_paired_rows(
            [frozen_row(outcome={"status": "loss"})],
            [event()],
            {"1": {"home": "Home Team", "away": "Away Team"}},
        )
        self.assertEqual(disagree[0], [])
        self.assertGreaterEqual(disagree[1].get("grade_disagreement_or_void", 0), 1)


class ClosingJoinTests(unittest.TestCase):
    def test_build_paired_rows_exact_join(self):
        rows, counts = bt.build_paired_rows(
            [frozen_row()],
            [event()],
            {"1": {"home": "Home Team", "away": "Away Team"}},
        )
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(row["outcome"], "win")
        self.assertAlmostEqual(row["p_a"], 0.5, places=9)
        self.assertAlmostEqual(row["p_b"], 0.6, places=9)
        self.assertEqual(row["recordedPrice"], -110)
        self.assertEqual(row["gameKey"], "NBA:1")
        self.assertEqual(counts["matched"], 1)

    def test_missing_event_is_counted_not_invented(self):
        rows, counts = bt.build_paired_rows([frozen_row()], [], {})
        self.assertEqual(rows, [])
        self.assertEqual(counts["no_unique_event"], 1)


class BlendLeakageTests(unittest.TestCase):
    def test_blend_weight_fit_only_on_training_rows(self):
        training, holdout = [], []
        for i in range(12):
            training.append(paired_row(
                gameId=f"t{i}", gameKey=f"NBA:t{i}", playerId=f"tp{i}",
                kickoff=kickoff(10), outcome="win" if i % 2 else "loss",
                p_a=0.5, p_b=0.9 if i % 2 else 0.1,
            ))
        for i in range(6):
            holdout.append(paired_row(
                gameId=f"h{i}", gameKey=f"NBA:h{i}", playerId=f"hp{i}",
                kickoff=kickoff(18), outcome="win", p_a=0.7, p_b=0.9,
            ))
        before = bt.fit_blend_weight(training, "NBA")
        changed = copy.deepcopy(holdout)
        for row in changed:
            row["outcome"] = "loss"
        after = bt.fit_blend_weight(training, "NBA")
        self.assertEqual(before["weight"], after["weight"])
        self.assertLessEqual(before["weight"], 0.2)  # B is much better on training

        original = bt.evaluate_closing(training + holdout, lock())
        flipped = bt.evaluate_closing(training + changed, lock())
        self.assertEqual(original["blend_fit"]["NBA"]["weight"], flipped["blend_fit"]["NBA"]["weight"])
        self.assertNotEqual(
            original["holdout_descriptive_only"]["A"]["calibration_all"]["brier"],
            flipped["holdout_descriptive_only"]["A"]["calibration_all"]["brier"],
        )

    def test_split_never_overlaps_and_excludes_outside_block(self):
        rows = [
            paired_row(gameId="old", gameKey="NBA:old", kickoff="2026-12-16T23:59:00Z"),
            paired_row(gameId="hold", gameKey="NBA:hold", kickoff="2026-12-17T00:00:00Z"),
            paired_row(gameId="late", gameKey="NBA:late", kickoff="2026-12-22T00:00:00Z"),
        ]
        split = bt.split_train_holdout(rows, lock())
        self.assertEqual([row["gameId"] for row in split["training_rows"]], ["old"])
        self.assertEqual([row["gameId"] for row in split["holdout_rows"]], ["hold"])
        self.assertEqual(split["excluded"], 1)
        self.assertFalse({row["gameKey"] for row in split["training_rows"]} & {row["gameKey"] for row in split["holdout_rows"]})

    def test_blend_probability_and_weights(self):
        self.assertAlmostEqual(bt.blend_probability(0.4, 0.7, 1.0), 0.4, places=9)
        self.assertAlmostEqual(bt.blend_probability(0.4, 0.7, 0.0), 0.7, places=9)
        with self.assertRaises(ValueError):
            bt.blend_probability(0.4, 0.7, 1.2)

    def test_thin_holdout_is_flagged_not_claimed(self):
        training = [paired_row(gameId=f"t{i}", gameKey=f"NBA:t{i}", kickoff=kickoff(10)) for i in range(3)]
        holdout = [paired_row(gameId=f"h{i}", gameKey=f"NBA:h{i}", kickoff=kickoff(18)) for i in range(2)]
        result = bt.evaluate_closing(training + holdout, lock())
        self.assertFalse(result["sufficient_for_out_of_sample_test"])
        self.assertEqual(result["coverage"]["training"]["rows"], 3)
        self.assertEqual(result["coverage"]["holdout"]["rows"], 2)

    def test_retired_holdout_is_descriptive_only_even_when_thresholds_met(self):
        rows = []
        for game in range(30):
            for i in range(4):
                rows.append(paired_row(
                    gameId=f"t{game}", gameKey=f"NBA:t{game}", playerId=f"tp{game}_{i}",
                    kickoff=kickoff(10), outcome="win" if i % 2 else "loss",
                ))
        for game in range(10):
            for i in range(5):
                rows.append(paired_row(
                    gameId=f"h{game}", gameKey=f"NBA:h{game}", playerId=f"hp{game}_{i}",
                    kickoff=kickoff(18), outcome="win" if i % 2 else "loss",
                ))
        active = bt.evaluate_closing(rows, lock())
        self.assertTrue(active["sufficient_for_out_of_sample_test"])
        self.assertEqual(active["holdout_status"], "LOCKED_OUT_OF_SAMPLE")
        retired_lock = {**lock(), "retired": True, "status": "RETIRED_READ_TWICE_NOT_OUT_OF_SAMPLE"}
        retired = bt.evaluate_closing(rows, retired_lock)
        self.assertTrue(retired["meets_sample_size_thresholds"])
        self.assertTrue(retired["holdout_retired"])
        self.assertEqual(retired["holdout_status"], "RETIRED_READ_TWICE_DESCRIPTIVE_ONLY")
        self.assertFalse(retired["sufficient_for_out_of_sample_test"])
        self.assertEqual(retired["holdout_descriptive_only"]["A"]["calibration_all"]["rows"], 50)


class SelectionAndSplitTests(unittest.TestCase):
    def setUp(self):
        self.rows = [
            paired_row(gameId="g1", gameKey="NBA:g1", playerId="p1", market="points", side="over", direction="over", p_b=0.80, p_a=0.50, recordedPrice=-110),
            paired_row(gameId="g1", gameKey="NBA:g1", playerId="p2", market="points", side="under", direction="under", p_b=0.55, p_a=0.50, recordedPrice=-110),
            paired_row(gameId="g2", gameKey="NBA:g2", playerId="p3", market="assists", side="over", direction="over", p_b=0.70, p_a=0.50, recordedPrice=-110),
            paired_row(gameId="g3", gameKey="NFL:g3", sport="NFL", playerId="p4", market="pass_yds", side="under", direction="under", p_b=0.65, p_a=0.50, recordedPrice=-110),
        ]
        self.weights = {"NBA": {"weight": 0.5}, "NFL": {"weight": 0.5}}

    def test_primary_top_side_per_game(self):
        predicted = bt.add_predictions(self.rows, self.weights)
        primary = bt._select_primary(predicted, "B")
        self.assertEqual(len(primary), 3)
        by_game = {row["gameKey"]: row for row in primary}
        self.assertEqual(by_game["NBA:g1"]["playerId"], "p1")
        self.assertEqual(by_game["NBA:g2"]["playerId"], "p3")
        self.assertEqual(by_game["NFL:g3"]["playerId"], "p4")

    def test_secondary_positive_ev(self):
        predicted = bt.add_predictions(self.rows, self.weights)
        secondary = bt._select_positive_ev(predicted, "B")
        self.assertEqual(len(secondary), 4)
        self.assertEqual(bt._select_positive_ev(predicted, "A"), [])  # -110/-110 no-vig at +100 is not positive

    def test_splits_by_sport_market_direction(self):
        report = bt.model_report(self.rows, self.weights)
        for model in ("A", "B", "C"):
            self.assertTrue(report[model]["available"])
            rules = report[model]["rules"]["primary_top_per_game"]
            self.assertIn("overall", rules)
            self.assertEqual(set(rules["by_sport"]), {"NBA", "NFL"})
            self.assertEqual(set(rules["by_market"]), {"assists", "pass_yds", "points"})
            self.assertEqual(set(rules["by_direction"]), {"over", "under"})
        self.assertEqual(report["B"]["rules"]["primary_top_per_game"]["overall"]["selections"], 3)
        self.assertEqual(report["B"]["calibration_by_sport"]["NBA"]["rows"], 3)
        self.assertEqual(report["B"]["calibration_by_direction"]["under"]["rows"], 2)


class ClvAndForwardTests(unittest.TestCase):
    def setUp(self):
        self.entry = {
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
            "forecast_at": "2026-12-09T11:00:00Z",
            "observed_at": "2026-12-09T12:00:00Z",
            "opposite_observed_at": "2026-12-09T12:01:00Z",
            "board_fetched_at": "2026-12-09T12:05:00Z",
            "tipoff": "2026-12-10T00:00:00Z",
            "provider_event_id": "e1",
            "win_probability": 0.55,
            "push_probability": 0,
            "model_version": "m1",
            "matchup_score": 85,
        }
        self.event = event()

    def test_entry_no_vig_requires_contemporaneous_opposite(self):
        fair = bt.entry_no_vig(self.entry)
        expected = bt.no_vig_pair(120, -140)["no_vig_side"]
        self.assertAlmostEqual(fair, expected, places=9)
        missing = dict(self.entry, opposite_american_odds=None)
        self.assertIsNone(bt.entry_no_vig(missing))
        too_far = dict(self.entry, opposite_observed_at="2026-12-09T12:03:00Z")
        self.assertIsNone(bt.entry_no_vig(too_far))

    def test_clv_matching_exact_same_line(self):
        matched = bt.clv_match(self.entry, self.event)
        self.assertIsNotNone(matched)
        self.assertEqual(matched["entry_price"], 120)
        self.assertEqual(matched["closing_price"], -110)
        self.assertAlmostEqual(matched["clv_probability_points"], 100 * (bt.implied(-110) - bt.implied(120)), places=3)
        self.assertGreater(matched["clv_probability_points"], 0)

    def test_clv_rejects_line_changes_stale_and_wrong_contract(self):
        bad_line = event(quotes=[quote(line=21.5), quote(side="Under", line=21.5)])
        self.assertIsNone(bt.clv_match(self.entry, bad_line))
        stale = event(quotes=[quote(stale=True), quote(side="Under", stale=True)])
        self.assertIsNone(bt.clv_match(self.entry, stale))
        wrong_side = event(quotes=[quote(side="Under")])
        self.assertIsNone(bt.clv_match(self.entry, wrong_side))
        wrong_type = event(quotes=[quote(line_type="alternate"), quote(side="Under", line_type="alternate")])
        self.assertIsNone(bt.clv_match(self.entry, wrong_type))
        wrong_event = event(eid="e2")
        self.assertIsNone(bt.clv_match(self.entry, wrong_event))
        late = event(quotes=[quote(closed="2026-12-09T11:30:00Z", seen="2026-12-09T11:40:00Z"), quote(side="Under", closed="2026-12-09T11:30:00Z", seen="2026-12-09T11:40:00Z")])
        self.assertIsNone(bt.clv_match(self.entry, late))  # entry observed after close

    def test_clv_ambiguous_latest_price_rejected(self):
        ambiguous = event(quotes=[quote(), quote(price=-120), quote(side="Under")])
        self.assertIsNone(bt.clv_match(self.entry, ambiguous))

    def test_forward_build_keeps_entry_price_and_clv(self):
        entries = [self.entry]
        grades = [{"entry_key": "entry1", "grade": "won"}]
        rows, counts = bt.build_forward_rows(entries, grades, [self.event])
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(row["recordedPrice"], 120)
        self.assertEqual(row["priceSource"], "entry")
        self.assertIsNotNone(row["clv_pp"])
        self.assertAlmostEqual(row["p_b"], 0.55)
        self.assertIsNotNone(row["p_a"])
        self.assertEqual(counts["matched"], 1)

    def test_forward_missing_opposite_keeps_b_but_not_a(self):
        entries = [dict(self.entry, opposite_american_odds=None, opposite_observed_at=None)]
        grades = [{"entry_key": "entry1", "grade": "won"}]
        rows, counts = bt.build_forward_rows(entries, grades, [self.event])
        self.assertEqual(len(rows), 1)
        self.assertIsNone(rows[0]["p_a"])
        self.assertIsNotNone(rows[0]["p_b"])
        self.assertGreaterEqual(counts.get("missing_or_ambiguous_opposite_entry_price", 0), 1)

    def test_forward_insufficient_flag(self):
        entries = [self.entry]
        grades = [{"entry_key": "entry1", "grade": "won"}]
        rows, _ = bt.build_forward_rows(entries, grades, [self.event])
        result = bt.evaluate_forward(rows)
        self.assertFalse(result["sufficient_for_entry_price_evidence"])
        self.assertEqual(result["model_results"], {})
        self.assertEqual(result["label"], "ENTRY_PRICE_EVIDENCE")


class DateWindowPaginationTests(unittest.TestCase):
    def setUp(self):
        self.now = dt.datetime(2026, 12, 23, 12, 0, tzinfo=dt.timezone.utc)
        self.scores = [
            {"id": "1", "status": "final", "commence_time": "2026-11-16T23:59:00Z"},
            {"id": "2", "status": "final", "commence_time": "2026-11-17T00:00:00Z"},
            {"id": "3", "status": "final", "commence_time": "2026-12-10T02:00:00Z"},
            {"id": "4", "status": "final", "commence_time": "2026-12-16T03:00:00Z"},
            {"id": "5", "status": "final", "commence_time": "2026-12-17T00:00:00Z"},
            {"id": "6", "status": "scheduled", "commence_time": "2026-12-15T03:00:00Z"},
        ]

    def test_window_is_inclusive_and_newest_first(self):
        selected, total = select_final_events(
            self.scores, self.now, 10,
            date_from="2026-11-17", date_to="2026-12-16",
        )
        self.assertEqual(total, 3)
        self.assertEqual([event["id"] for event in selected], ["4", "3", "2"])

    def test_offset_pages_through_window(self):
        first, total = select_final_events(
            self.scores, self.now, 2,
            date_from="2026-11-17", date_to="2026-12-16", offset=0,
        )
        second, total = select_final_events(
            self.scores, self.now, 2,
            date_from="2026-11-17", date_to="2026-12-16", offset=2,
        )
        self.assertEqual(total, 3)
        self.assertEqual([event["id"] for event in first], ["4", "3"])
        self.assertEqual([event["id"] for event in second], ["2"])

    def test_window_validation_and_31_day_max(self):
        self.assertIsNone(parse_window("", ""))
        with self.assertRaises(ValueError):
            parse_window("2026-11-17", "")
        with self.assertRaises(ValueError):
            parse_window("2026-12-16", "2026-11-17")
        with self.assertRaises(ValueError):
            parse_window("2026-11-16", "2026-12-17")

    def test_recent_mode_and_call_cap(self):
        selected, total = select_final_events(self.scores, self.now, 10, days=3)
        self.assertEqual(total, 0)  # All fixture events are older than three days.
        self.assertEqual(selected, [])
        self.assertEqual(report_call_cap(8, 5), 170)
        self.assertLessEqual(report_call_cap(8, 5), MAX_REPORT_PROPLINE_CALLS)


if __name__ == "__main__":
    unittest.main()
