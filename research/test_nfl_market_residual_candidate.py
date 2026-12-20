import unittest
import numpy as np
import pandas as pd
from nfl_market_residual_candidate import predict


def fixture():
    rows = []
    for season in range(2016, 2019):
        for week in range(1, 18):
            for i in range(10):
                rows.append(dict(game_id=f'{season}-{week}-{i}', season=season,
                                 week=week, game_type='REG', home_team=f'H{i}',
                                 away_team=f'A{i}', location='Home',
                                 home_score=21+(i+week)%8, away_score=20,
                                 home_qb_id=f'HQ{i}', away_qb_id=f'AQ{i}',
                                 spread_line=(-1)**i*3.5,
                                 home_spread_odds=-110, away_spread_odds=-110))
    return pd.DataFrame(rows)


class MarketResidualTest(unittest.TestCase):
    def test_prior_week_only(self):
        rows = fixture()
        target = (rows.season == 2018) & (rows.week >= 10)
        base = predict(rows)
        changed = rows.copy()
        changed.loc[target, 'home_score'] += 24
        alternate = predict(changed)
        # A full week is evaluated before any games in that week update either model.
        allowed = (base.season < 2018) | ((base.season == 2018) & (base.week <= 10))
        np.testing.assert_array_equal(base.loc[allowed, 'prediction'],
                                      alternate.loc[allowed, 'prediction'])
        self.assertTrue((np.abs(base.correction) <= 3).all())
        self.assertTrue((base.iloc[:400].correction == 0).all())
        self.assertFalse(np.array_equal(base.loc[~allowed, 'prediction'],
                                        alternate.loc[~allowed, 'prediction']))

    def test_missing_outcome_does_not_enter_training(self):
        rows = fixture()
        missing = rows.index[-1]
        base = predict(rows)
        rows.loc[missing, 'home_score'] = np.nan
        modified = predict(rows)
        np.testing.assert_array_equal(base.prediction, modified.prediction)


if __name__ == '__main__':
    unittest.main()
