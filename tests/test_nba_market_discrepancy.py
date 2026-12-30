import unittest
from dataclasses import replace
from scripts.nba_market_discrepancy import Pair, choose, evaluate

BASE = Pair("basketball_nba","game","player","player_points","hr",20.5,
            100,-120,1000,1001,2000,True)

def peer(book, **kwargs):
    return replace(BASE, book=book, over=-150, under=130, **kwargs)

class TestMarketResearch(unittest.TestCase):
    def choose(self, pairs):
        return choose(pairs,"hr",["a","b"],0,3000)[0]

    def test_two_reference_books_required(self):
        self.assertEqual(self.choose([BASE,peer("a")]), [])
        self.assertEqual(len(self.choose([BASE,peer("a"),peer("b")])), 1)

    def test_future_snapshot_cannot_be_used(self):
        self.assertEqual(self.choose([BASE,peer("a"),peer("b",available=1002)]), [])

    def test_line_not_interchangeable(self):
        self.assertEqual(self.choose([BASE,peer("a"),peer("b",line=21.5)]), [])

    def test_no_unknown_or_alternate_or_other_sport(self):
        for p in (peer("unknown"),peer("b",main=False),peer("b",sport="americanfootball_nfl")):
            self.assertEqual(self.choose([BASE,peer("a"),p]), [])

    def test_stale_and_ambiguous_quotes(self):
        self.assertEqual(self.choose([BASE,peer("a"),peer("b",observed=50)]), [])
        dup=replace(peer("b"),over=-140)
        self.assertEqual(self.choose([BASE,peer("a"),peer("b"),dup]), [])

    def test_later_conflict_cannot_erase_preexisting_decision(self):
        dup=replace(peer("b"),over=-140,available=1002)
        self.assertEqual(self.choose([BASE,peer("a"),peer("b"),dup]),
                         self.choose([BASE,peer("a"),peer("b")]))

    def test_one_decision_and_close_only_evaluation(self):
        close=replace(BASE,over=-140,under=120,observed=1900,available=1901)
        result={"sport":"basketball_nba","event":"game","player":"player",
                "market":"player_points","tipoff":2000,"resolved":2200,"actual":21}
        rows=[BASE,peer("a"),peer("b"),close]
        r=evaluate(rows,[result],"hr",["a","b"],0,3000)
        self.assertEqual(r["decisions"],1)
        self.assertEqual(r["return_per_unit"],1)
        self.assertGreater(r["mean_fair_price_clv"],0)
        self.assertFalse(r["promote"])
        result["resolved"]=3050
        r=evaluate(rows,[result],"hr",["a","b"],0,3000)
        self.assertEqual(r["decisions"],1)
        self.assertIsNone(r["return_per_unit"])

    def test_shifted_close_only_reports_line(self):
        close=replace(BASE,line=21.5,observed=1900,available=1901)
        r=evaluate([BASE,peer("a"),peer("b"),close],[],"hr",["a","b"],0,3000)
        self.assertEqual(r["mean_line_clv"],1)
        self.assertIsNone(r["mean_fair_price_clv"])

    def test_post_tipoff_close_not_used(self):
        close=replace(BASE,observed=1999,available=2000)
        r=evaluate([BASE,peer("a"),peer("b"),close],[],"hr",["a","b"],0,3000)
        self.assertEqual(r["line_clv_count"],0)

    def test_empty_data_does_not_claim_edge(self):
        r=evaluate([],[],"hr",["a","b"],0,3000)
        self.assertEqual(r["decisions"],0)
        self.assertIsNone(r["return_per_unit"])

if __name__ == "__main__":
    unittest.main()
