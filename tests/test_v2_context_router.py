import unittest
from datetime import datetime,timezone,timedelta
from scripts.v2_context_router import context_router
from scripts.v2_identity import Identity
from scripts.v2_market_contracts import Contract
from nfl_live_injuries import INJURIES_URL

class RouterTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,31,tzinfo=timezone.utc)
        self.start=self.now+timedelta(hours=1)
        t=self.now.isoformat()
        self.records=[Identity(s,k,p,q,"fixture",self.now) for s,k,p,q in [("NBA","player","nba:1","42"),("NBA","event","1","game-a"),("NFL","player","nfl:1","gsis-1"),("NFL","event","1","game-b")]]
        self.feeds={"NBA":{"generated_at":t,"injuries":[{"player_id":"42","status":"OUT"}]},"NFL":{"diagnostics":{"status":"ok","source":INJURIES_URL,"observed_at":t,"source_updated_at":t},"reports":{}}}
        self.starts={("NBA","1"):self.start,("NFL","1"):self.start}
    def route(self,sport):
        c=Contract(sport,"1","player_points" if sport=="NBA" else "player_receptions",sport.lower()+":1",None,"full","test","over")
        return context_router(self.records,self.feeds,self.starts,self.now,{"fixture"})(c)
    def test_nba(self):
        self.assertEqual(self.route("NBA")["injury"],"uncertain")
    def test_nfl(self):
        self.assertEqual(self.route("NFL")["injury"],"unknown")
    def test_missing_event(self):
        self.records.pop(1)
        with self.assertRaises(ValueError): self.route("NBA")
    def test_missing_player(self):
        self.records.pop(0)
        with self.assertRaises(ValueError): self.route("NBA")
