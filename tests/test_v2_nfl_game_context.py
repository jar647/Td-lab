import unittest
from datetime import datetime,timezone,timedelta
from scripts.v2_nfl_game_context import adapt
from scripts.v2_market_contracts import Contract
from nfl_live_injuries import INJURIES_URL

class NFLGameContextTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,31,tzinfo=timezone.utc)
        self.start=self.now+timedelta(hours=1)
        self.c=Contract("NFL","1","totals","game",None,"full","fixture","over")
        self.fixture=dict(gameId="a",start=self.start.isoformat(),home="A",away="B")
        self.teams={t:dict(live_source=dict(source=INJURIES_URL,status="ok",observed_at=self.now.isoformat()),reports=[]) for t in ("A","B")}
    def check(self):
        return adapt(self.c,self.teams,{"1":"a"},self.fixture,self.now,self.start)
    def test_empty_not_healthy(self):
        self.assertEqual(self.check()["injury"],"unknown")
    def test_out(self):
        self.teams["A"]["reports"]=[dict(game_id="a",team="A",opponent="B",designation="OUT")]
        self.assertEqual(self.check()["injury"],"uncertain")
    def test_wrong_game(self):
        self.fixture["gameId"]="b"
        with self.assertRaises(ValueError): self.check()
    def test_stale(self):
        self.teams["A"]["live_source"]["observed_at"]=(self.now-timedelta(hours=2)).isoformat()
        with self.assertRaises(ValueError): self.check()
