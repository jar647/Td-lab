import unittest
import pandas as pd
from nfl_efficiency_candidate import predict,summarize,FEATURES

class EfficiencyTests(unittest.TestCase):
    def test_current_game_pbp_is_not_a_feature(self):
        schedule=pd.DataFrame([dict(game_id=str(i),season=2024+i//18,week=i%18+1,game_type='REG',home_team='A',away_team='B',home_score=20+i%5,away_score=14,spread_line=5.,home_rest=7,away_rest=7,location='Home') for i in range(325)])
        rows=pd.DataFrame([dict(game_id=str(i),posteam=t,defteam=o,**{k:.1 for k in FEATURES}) for i in range(325) for t,o in [('A','B'),('B','A')]])
        a=predict(schedule,rows).set_index('id').prediction
        rows.loc[rows.game_id=='320',FEATURES]=10.
        schedule.loc[320,['home_score','away_score','spread_line']]=[0,100,-40]
        b=predict(schedule,rows).set_index('id').prediction
        self.assertEqual(a['320'],b['320']); self.assertNotEqual(a['321'],b['321'])
    def test_play_summarizer_separates_pass_and_rush(self):
        rows=pd.DataFrame([dict(game_id='1',posteam='A',defteam='B',epa=1.,success=1,pass_attempt=1,rush_attempt=0,qb_dropback=1,interception=0,fumble_lost=0),dict(game_id='1',posteam='A',defteam='B',epa=-1.,success=0,pass_attempt=0,rush_attempt=1,qb_dropback=0,interception=0,fumble_lost=1)])
        r=summarize(rows).iloc[0]; self.assertEqual(r.pass_epa,1.);self.assertEqual(r.rush_epa,-1.);self.assertEqual(r.turnover,.5)

if __name__=='__main__': unittest.main()
