import unittest
from nfl_game_learning_results import completed_game_stats

class TestPostgameStats(unittest.TestCase):
    def test_final_only_reconciled_and_deduped(self):
        finals={'g':{'home':24,'away':17,'home_team':'H','away_team':'A'}}
        rows=[]
        for team,other in [('H','A'),('A','H')]:
            for i in range(30):
                rows.append({'game_id':'g','season':2026,'week':10,'season_type':'REG',
                             'posteam':team,'defteam':other,'play_id':team+str(i),
                             'play_type':'run' if i<15 else 'pass','no_play':0,'epa':0.1,
                             'yards_gained':4 if i<15 else 7,'total_home_score':24,'total_away_score':17})
        rows += [dict(rows[0]),dict(rows[1],game_id='live')]
        stats=completed_game_stats(rows,finals,2026)
        self.assertEqual(stats['g']['pace'],60)
        self.assertEqual(stats['g']['teams']['H']['rush_yards'],60)
        self.assertEqual(stats['g']['teams']['A']['net_pass_yards'],105)
        self.assertNotIn('live',stats)
        self.assertEqual(completed_game_stats(rows,{'g':dict(finals['g'],home=25)},2026),{})
        self.assertEqual(completed_game_stats([r for r in rows if r['posteam']=='H'],finals,2026),{})

if __name__=='__main__':
    unittest.main()
