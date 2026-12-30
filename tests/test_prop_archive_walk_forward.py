import unittest
from scripts import prop_archive_walk_forward as w


def row(game="g", kickoff=1000, resolved=1100, actual=12, line=10.5,
        forecast=900, captured=901, player="example", sport="basketball_nba"):
    return w.Row(sport, game, kickoff, "player_points", player, actual, resolved,
                 line, -110, -110, captured, forecast)


def raw(r):
    return list(vars(r).values())


class ArchiveWalkForwardTests(unittest.TestCase):
    def test_strict_pregame_exact_pair_timestamps(self):
        self.assertTrue(row().priced)
        self.assertFalse(row(captured=1000).priced)
        self.assertFalse(row(captured=1021, forecast=900, kickoff=2000).priced)
        self.assertFalse(row(captured=899).priced)
        self.assertFalse(row(line=None).priced)

    def test_actuals_require_final_and_deduplicated_event_player_market(self):
        r = row()
        rows, counts = w.parse_rows([raw(r), raw(r), raw(row(game="future", resolved=5000)),
                                     raw(row(game="same", resolved=1000)),raw(row(game="ok"))],2000)
        self.assertEqual([r.game for r in rows],["ok"])
        self.assertEqual(counts["duplicate_rows_rejected"],2)
        self.assertEqual(counts["invalid_rows"],2)

    def test_full_available_history_not_future_or_same_game(self):
        target = row(kickoff=2000, resolved=2100, forecast=1800, captured=1801)
        previous = [row(game=str(i),kickoff=100+i*100,resolved=200+i*100,actual=i+8)
                    for i in range(5)]
        previous += [row(game="late",kickoff=1200,resolved=1800,actual=99),
                     row(game="future",kickoff=2001,resolved=2100,actual=99),
                     target]
        pred = w.historical_prediction(target,previous)
        self.assertEqual(pred["n"],5)
        self.assertEqual(pred["mean"],10)
        self.assertAlmostEqual(pred["p"],2.5/6)
        self.assertIsNone(w.historical_prediction(target,previous[:4]))

    def test_market_fit_waits_for_settlement_and_independent_games(self):
        fit = w.Fit()
        for g in range(10):
            for p in range(5):
                fit.enqueue(row(game=str(g),kickoff=100,resolved=300,actual=12,player=str(p)),
                            {"market":.8,"independent":.2})
        self.assertIsNone(fit.weight(300,400))
        self.assertEqual(fit.weight(301,400),1)
        self.assertEqual(fit.n,50)
        self.assertEqual(len(fit.games),10)

    def test_pushes_do_not_train_decisive_probability(self):
        fit=w.Fit()
        fit.enqueue(row(actual=10,line=10),{"market":.5,"independent":.5})
        self.assertFalse(fit.pending)

    def test_aggregate_game_weight_not_artificial_row_independence(self):
        rows=[{"game":"a","y":1,"market":.8,"independent":.2,"blend":.8}]*8
        rows += [{"game":"b","y":0,"market":.8,"independent":.2,"blend":.8}]
        m=w.score_predictions(rows)
        self.assertEqual(m["games"],2)
        self.assertEqual(m["metrics"]["market"]["game_balanced_brier"],.34)
        self.assertNotEqual(m["metrics"]["market"]["brier"],.34)

    def test_not_a_model_promotion_even_with_rows(self):
        report=w.evaluate([raw(row())],500,2000)
        self.assertFalse(report["promote"])
        self.assertFalse(report["counts_toward_live_forward"])
        self.assertIsNone(report["sports"]["basketball_nba"]["test"])


if __name__ == "__main__":
    unittest.main()
