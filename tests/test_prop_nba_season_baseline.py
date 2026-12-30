import unittest
from scripts import prop_nba_season_baseline as m
from scripts import prop_archive_walk_forward as w

def player(id="a",name="Example",did_not=False,mins="25:30"):
    return {"id":id,"name":name,"didNotPlay":did_not,"stats":{"MIN":mins,"PTS":"20","REB":"5","AST":"4","3PM":2,"STL":"0","BLK":"1"}}

def game(id="1",date="2026-10-25T00:00:00Z",season=2,status="STATUS_FINAL",players=None):
    return {"id":id,"date":date,"season_type":season,"status":status,"players":players if players is not None else [player()]}

class NBASeasonBaselineTests(unittest.TestCase):
    def test_excludes_preseason_scheduled_dnp_and_zero_minutes(self):
        box={"games":[game(),game("2",season=1),game("3",status="STATUS_SCHEDULED"),
                      game("4",players=[player(did_not=True)]),game("5",players=[player(mins="0")])]}
        h,c=m.build_history(box,w.epoch("2026-12-30T00:00:00Z"))
        self.assertEqual(c["verified_positive_minute_appearances"],1)
        self.assertEqual(h[("example","player_points_rebounds_assists")][0].actual,29)
        self.assertEqual(h[("example","player_steals")][0].actual,0)

    def test_ambiguous_name_rejected(self):
        box={"games":[game(),game("2",players=[player(id="other",name="Example")])]}
        h,c=m.build_history(box,w.epoch("2026-12-30T00:00:00Z"))
        self.assertEqual(c["ambiguous_names"],1)
        self.assertFalse(h)

    def test_late_box_score_cannot_enter_pregame_history(self):
        box={"games":[game(str(i),date=f"2026-10-{20+i}T00:00:00Z") for i in range(6)]}
        h,_=m.build_history(box,w.epoch("2026-12-30T00:00:00Z"))
        t=w.epoch("2026-10-25T10:00:00Z")
        target=w.Row("basketball_nba","book",t+3600,"player_points","example",25,t+7200,19.5,-110,-110,t,t)
        p=w.historical_prediction(target,h[("example","player_points")])
        self.assertEqual(p["n"],5)
        self.assertEqual(p["mean"],20)

    def test_aggregate_empty_and_no_promotion(self):
        r=m.evaluate([],{"games":[]},0,100)
        self.assertFalse(r["promote"])
        self.assertIsNone(r["same_rows_comparison"])

if __name__=="__main__":
    unittest.main()
