import unittest
from research_lab.metrics import evaluate

def fixture(**changes):
    row=dict(game_id="one", feature_max_at="2024-01-01T12:00:00Z",
             forecast_at="2024-01-01T13:00:00Z", tipoff_at="2024-01-01T14:00:00Z",
             home_score=24, away_score=17, pred_home=21, pred_away=20,
             home_win_probability=.6, tie_probability=.01,
             closing_home_spread=-4, closing_total=42)
    row.update(changes)
    return row

class MetricsTest(unittest.TestCase):
    def test_score_identities(self):
        result=evaluate([fixture()])
        self.assertEqual(result["errors"]["margin"]["bias"],-6)
        self.assertEqual(result["errors"]["total"]["mae"],0)
        self.assertEqual(result["closing_margin_mae"],3)
        self.assertEqual(result["closing_total_mae"],1)
        self.assertAlmostEqual(result["multiclass_brier"],.4**2+.39**2+.01**2)
    def test_leakage(self):
        for row in (fixture(feature_max_at="2024-01-01T15:00:00Z"),
                    fixture(forecast_at="2024-01-01T14:00:00Z")):
            with self.assertRaises(ValueError): evaluate([row])
    def test_duplicate(self):
        with self.assertRaises(ValueError): evaluate([fixture(),fixture()])
    def test_invalid_probability(self):
        with self.assertRaises(ValueError): evaluate([fixture(home_win_probability=1)])
    def test_missing_lines(self):
        result=evaluate([fixture(closing_total=None,closing_home_spread=None)])
        self.assertIsNone(result["closing_total_mae"])
        self.assertEqual(result["closing_margin_n"],0)

if __name__=="__main__": unittest.main()
