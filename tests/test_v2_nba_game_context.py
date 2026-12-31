import unittest
from datetime import datetime,timezone,timedelta
from scripts.v2_nba_game_context import adapt
from scripts.v2_market_contracts import Contract

class GameContextTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,31,tzinfo=timezone.utc)
        self.start=self.now+timedelta(hours=1)
        self.c=Contract("NBA","1","totals","game",None,"full","fixture","over")
        t=self.now.isoformat()
        self.feed={"sources":{"lineups":{"status":"ok","retrieved_at":t}},"games":{"a":{"observed_at":t,"tipoff":self.start.isoformat(),"teams":{k:{"status":"CONFIRMED","starters":[{"nba_id":str(i+1),"status":"Confirmed","availability":"Active"} for i in range(5)]} for k in ("A","B")}}}}
    def check(self):
        return adapt(self.c,self.feed,{"1":"a"},self.now,self.start)
    def test_confirmed(self):
        self.assertEqual(self.check()["lineup"],"confirmed")
    def test_expected(self):
        self.feed["games"]["a"]["teams"]["A"]["status"]="EXPECTED"
        self.assertEqual(self.check()["lineup"],"uncertain")
    def test_stale(self):
        self.feed["sources"]["lineups"]["retrieved_at"]=(self.now-timedelta(hours=3)).isoformat()
        with self.assertRaises(ValueError): self.check()
    def test_wrong_game(self):
        self.feed["games"]["a"]["tipoff"]=self.now.isoformat()
        with self.assertRaises(ValueError): self.check()
    def test_duplicate_starter(self):
        starters=self.feed["games"]["a"]["teams"]["A"]["starters"]
        starters[1]=dict(starters[0])
        self.assertEqual(self.check()["lineup"],"uncertain")
    def test_inactive_starter(self):
        self.feed["games"]["a"]["teams"]["A"]["starters"][0]["availability"]="Inactive"
        self.assertEqual(self.check()["lineup"],"uncertain")
