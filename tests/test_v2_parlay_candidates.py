import unittest
from datetime import datetime,timezone,timedelta
from scripts.v2_market_contracts import Contract,Quote
from scripts.v2_parlay_candidates import construct

class CandidateTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,31,tzinfo=timezone.utc)
    def q(self,event,player,market="player_points",sport="NBA"):
        return Quote(Contract(sport,event,market,player,None,"full","fixture","over"),"hardrock",self.now,self.now+timedelta(hours=1),-110,-110,True)
    def test_sgp(self):
        r=construct([(self.q("1","a"),.1),(self.q("1","b"),.2)],self.now,legs=2,kind="SGP")
        self.assertEqual(len(r["tickets"]),1)
        self.assertEqual(r["plays"],[])
    def test_multi(self):
        r=construct([(self.q("1","a"),.1),(self.q("2","b",sport="NFL"),.2)],self.now,legs=2,kind="MULTI_GAME")
        self.assertEqual(len(r["tickets"]),1)
    def test_duplicate_player(self):
        r=construct([(self.q("1","a"),.1),(self.q("1","a","player_assists"),.2)],self.now,legs=2,kind="ANY")
        self.assertEqual(r["tickets"],[])
    def test_game_conflict(self):
        r=construct([(self.q("1","a","h2h"),.1),(self.q("1","b","h2h"),.2)],self.now,legs=2,kind="ANY")
        self.assertEqual(r["tickets"],[])
    def test_limit(self):
        r=construct([(self.q("1",str(i)),.1) for i in range(5)],self.now,legs=2,kind="ANY",max_tickets=2)
        self.assertEqual(len(r["tickets"]),2)
        self.assertEqual(r["eligible_combinations"],10)
    def test_mixed(self):
        r=construct([(self.q("1","a"),.1),(self.q("1","b"),.2),(self.q("2","c"),.3)],self.now,legs=3,kind="MIXED")
        self.assertEqual(len(r["tickets"]),1)

    def test_player_filter_precedes_ranking_and_budget(self):
        pool=[(self.q("1","Home","h2h"),.9),(self.q("2","Away","h2h"),.8),(self.q("3","p"),.1)]
        r=construct(pool,self.now,legs=2,kind="MULTI_GAME",max_tickets=1,require_player=True)
        self.assertEqual(r["eligible_combinations"],2)
        self.assertTrue(any(q.contract.market.startswith("player_") for q in r["tickets"][0]["legs"]))
    def test_max_three_same_game_groups(self):
        pool=[(self.q("1",str(i)),.2) for i in range(4)]+[(self.q("2","other"),.3)]
        r=construct(pool,self.now,legs=5,kind="MIXED",max_same_game=3,require_player=True)
        self.assertEqual(r["eligible_combinations"],0)
        self.assertEqual(construct(pool,self.now,legs=5,kind="MIXED")["eligible_combinations"],1)
