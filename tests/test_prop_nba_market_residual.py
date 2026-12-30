import unittest
from scripts import prop_nba_market_residual as m
from scripts import prop_archive_walk_forward as w

class MarketResidualTests(unittest.TestCase):
    def test_no_future_or_same_boundary_appearance(self):
        def appearance(i,team="A"):
            return dict(id="1",name="example",team=team,opp="B",pos="G",minutes=30,
                        values={"player_points":20},start=i*100,settled=i*100+100)
        games=[(100*i+100,str(i),[appearance(i)]) for i in range(6)]
        history=m.History(games); history.advance(600)
        self.assertEqual(len(history.players["1"]),5)
        r=w.Row("basketball_nba","book",1000,"player_points","example",20,2000,19.5,-110,-110,600,600)
        f,reason=history.features(r,{"home":"A","away":"B"})
        self.assertIsNone(reason)
        self.assertEqual(f["prior_n"],5)
        self.assertNotIn("actual",f)
        self.assertEqual(history.features(r,{"home":"C","away":"B"})[1],"team_not_supported")
        history.advance(601); self.assertEqual(len(history.players["1"]),6)

    def test_current_game_position_and_result_do_not_enter_features(self):
        games=[]
        for i in range(6):
            games.append((100*i+100,str(i),[dict(id="1",name="example",team="A",opp="B",pos="G",minutes=30,
                         values={"player_points":20},start=i*100,settled=i*100+100)]))
        history=m.History(games);history.advance(700)
        a=w.Row("basketball_nba","book",1000,"player_points","example",1,2000,19.5,-110,-110,700,700)
        b=w.Row("basketball_nba","book",1000,"player_points","example",100,2000,19.5,-110,-110,700,700)
        fa,_=history.features(a,{"home":"A","away":"B"});fb,_=history.features(b,{"home":"A","away":"B"})
        self.assertEqual(fa["x"],fb["x"]);self.assertNotEqual(fa["y"],fb["y"])

    def test_fit_coverage_requires_games_and_rows(self):
        data=[{"game":str(i//5),"x":[1,0,1,1,1,1],"market":.5,"y":1} for i in range(100)]
        self.assertIsNone(m.fit(data[:99],2))
        self.assertIsNone(m.fit([{**r,"game":"one"} for r in data],2))
        beta=m.fit(data,6)
        self.assertEqual(len(beta),6)
        self.assertGreater(m.predict(data[0],beta),.5)

    def test_bootstrap_difference_uses_game_clusters(self):
        rows=[{"game":"a","y":1,"market":.5,"candidate":.75}]*40
        rows+=[{"game":"b","y":0,"market":.5,"candidate":.75}]
        self.assertAlmostEqual(m.game_bootstrap(rows,"candidate")["difference"],.0625)

    def test_no_live_promotion(self):
        r=m.evaluate([],{"games":[]},[],0,100)
        self.assertFalse(r["promote"])
        self.assertIsNone(r["test"])

if __name__=="__main__": unittest.main()
