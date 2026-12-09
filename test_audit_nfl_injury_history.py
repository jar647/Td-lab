import unittest
import pandas as pd
from audit_nfl_injury_history import evaluate, variants

class InjuryHistoryTest(unittest.TestCase):
    def fixture(self):
        schedule=[];snaps=[];records=[]
        for week in range(1,10):
            game_id=f'2025_{week:02}_A_B'
            schedule.append(dict(season=2025,week=week,game_type='REG',gameday=f'2025-10-{week:02}',gametime='20:00',game_id=game_id,home_team='B',away_team='A'))
            absent=week in (2,4,6,8,9)
            for i in range(11):
                snaps.append(dict(season=2025,week=week,team='B',pfr_player_id=f'p{i}' if i or not absent else 'replacement',offense_pct=1.,defense_pct=1.))
            records.append(dict(game_id=game_id,season=2025,week=week,home='B',away='A',actual_home=20,actual_away=30 if absent else 20,candidate_home=20,candidate_away=20))
        rosters=[dict(season=2025,team='B',gsis_id='g0',pfr_id='p0')]
        injuries=[dict(season=2025,week=8,team='B',gsis_id='g0',position='LB',report_status='Out',date_modified='2025-10-06T12:00:00Z')]
        return tuple(map(pd.DataFrame,(schedule,snaps,rosters,injuries)))+(records,)
    def test_shrink(self):
        s=variants(12.73,5,.8)
        self.assertAlmostEqual(s['current8'],4.896153846)
        self.assertAlmostEqual(s['shrink32'],1.720270270)
        self.assertLess(s['snap_weighted32'],s['shrink32'])
    def test_chronology_and_target_snap_independence(self):
        schedule,snaps,rosters,injuries,records=self.fixture()
        report=evaluate(schedule,snaps,rosters,injuries,records)
        self.assertEqual(report['isolated_games'],1)
        row=report['observations'][0]
        self.assertEqual(row['absent_games'],3)
        self.assertEqual(row['present_games'],4)
        self.assertEqual(row['actual_residual'],10)
        no_target=evaluate(schedule,snaps[snaps.week<8],rosters,injuries,records)
        self.assertEqual(report['observations'],no_target['observations'])
        late=injuries.assign(date_modified='2025-10-08T20:00:00Z')
        self.assertEqual(evaluate(schedule,snaps,rosters,late,records)['isolated_games'],0)
if __name__=='__main__':unittest.main()
