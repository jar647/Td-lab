import unittest
import numpy as np
import pandas as pd
from spread_strength_candidate import nfl_forecasts, nba_forecasts, ats_probabilities

class LeakageTests(unittest.TestCase):
    def test_nfl_target_outcomes_quotes_and_qbs_cannot_change_forecast(self):
        s=pd.DataFrame([dict(game_id=str(w),season=2024,week=w,game_type='REG',home_team='A',away_team='B',home_score=30,away_score=10,spread_line=5.,home_qb_id='h',away_qb_id='a',location='Home') for w in range(1,5)])
        p=nfl_forecasts(s).set_index('id').prediction
        modified=s.copy(); modified.loc[2,['home_score','away_score','spread_line','home_qb_id']]=[0,100,-40,'different']
        q=nfl_forecasts(modified).set_index('id').prediction
        self.assertEqual(p['3'],q['3']); self.assertNotEqual(p['4'],q['4'])
        modified=s.copy(); modified.loc[2,['home_score','away_score']]=np.nan
        self.assertEqual(p['3'],nfl_forecasts(modified).set_index('id').prediction['3'])
    def test_nfl_same_week_is_frozen(self):
        s=pd.DataFrame([dict(game_id=str(i),season=2024,week=w,game_type='REG',home_team='A',away_team='B',home_score=30,away_score=10,spread_line=5.,home_qb_id='h',away_qb_id='a',location='Home') for i,w in enumerate([1,1,2])])
        p=nfl_forecasts(s); self.assertEqual(p.prediction[0],p.prediction[1]); self.assertNotEqual(p.prediction[1],p.prediction[2])
    def test_ats_probability_never_uses_target_outcome_or_target_prices(self):
        f=pd.DataFrame([dict(season=2024,week=w,prediction=3.,actual=float(w%4),market=2.,home_price=-110,away_price=-110) for w in range(1,9)])
        a=ats_probabilities(f,2)
        f.loc[4,['actual','home_price','away_price']]=[100,-200,150]
        b=ats_probabilities(f,2)
        self.assertEqual(a.loc[4,'home_cover'],b.loc[4,'home_cover'])
        self.assertNotEqual(a.loc[4,'market_fair'],b.loc[4,'market_fair'])
        self.assertTrue(0<b.loc[4,'home_cover']<1)

    def test_nba_target_box_does_not_affect_prediction(self):
        games=[dict(id=str(i),date=str(pd.Timestamp('2024-10-01',tz='UTC')+pd.Timedelta(hours=12*i)),home='A',away='B',homePoints=115,awayPoints=100,poss=100.,duration=48.,neutral=False) for i in range(70)]
        for eff in [False,True]:
            p=nba_forecasts(games,efficiency=eff).set_index('id')
            modified=[dict(g) for g in games]; modified[-1].update(homePoints=0,awayPoints=200,poss=40.,duration=100.)
            q=nba_forecasts(modified,efficiency=eff).set_index('id')
            self.assertEqual(p.loc['69','prediction'],q.loc['69','prediction'])

if __name__=='__main__': unittest.main()
