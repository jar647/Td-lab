import unittest
from datetime import datetime,timedelta,timezone
from scripts.v2_game_pairs import normalize

class GamePairsTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,30,18,tzinfo=timezone.utc)
    def board(self,sport,market,sides):
        return [dict(id="123",sport_key=sport,home_team="Home",away_team="Away",commence_time=(self.now+timedelta(hours=1)).isoformat(),bookmakers=[dict(key="hardrock",markets=[dict(key=market,line_type="main",last_update=self.now.isoformat(),outcomes=[dict(name=n,point=p,price=-110,last_seen_at=self.now.isoformat()) for n,p in sides])])])]
    def test_both_sports(self):
        for sport in ("basketball_nba","football_nfl"):
            for market,sides in (("h2h",[("Home",None),("Away",None)]),("spreads",[("Home",-3.5),("Away",3.5)]),("totals",[("Over",45.5),("Under",45.5)])):
                self.assertEqual(len(normalize(self.board(sport,market,sides),self.now,"synthetic")),2)
    def test_spread_mismatch(self):
        self.assertEqual(normalize(self.board("football_nfl","spreads",[("Home",-3.5),("Away",4.5)]),self.now,"synthetic"),[])
    def test_total_mismatch(self):
        self.assertEqual(normalize(self.board("basketball_nba","totals",[("Over",220.5),("Under",221.5)]),self.now,"synthetic"),[])
    def test_settlement_gate(self):
        with self.assertRaises(ValueError):
            normalize([],self.now,None)
    def test_stale(self):
        board=self.board("football_nfl","h2h",[("Home",None),("Away",None)])
        board[0]["bookmakers"][0]["markets"][0]["last_update"]=(self.now-timedelta(minutes=6)).isoformat()
        self.assertEqual(normalize(board,self.now,"synthetic"),[])
    def test_alternate(self):
        board=self.board("football_nfl","spreads",[("Home",-3.5),("Away",3.5)])
        board[0]["bookmakers"][0]["markets"][0]["outcomes"][0]["line_type"]="alternate"
        self.assertEqual(normalize(board,self.now,"synthetic"),[])
    def test_missing_side(self):
        self.assertEqual(normalize(self.board("football_nfl","h2h",[("Home",None)]),self.now,"synthetic"),[])
