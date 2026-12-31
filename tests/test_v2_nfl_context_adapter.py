import unittest
from datetime import datetime,timezone,timedelta
from scripts.v2_market_contracts import Contract
from scripts.v2_nfl_context_adapter import adapt
from nfl_live_injuries import INJURIES_URL

class NFLContextTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,31,12,tzinfo=timezone.utc)
        self.start=self.now+timedelta(hours=1)
        self.c=Contract("NFL","1","player_receptions","nfl:2",None,"full","test","over")
        stamp=self.now.isoformat()
        self.feed={"diagnostics":{"status":"ok","source":INJURIES_URL,"observed_at":stamp,"source_updated_at":stamp},"reports":{"gsis-2":{"gameId":"game-1","source":INJURIES_URL,"status":"OUT","reportedAt":stamp,"observedAt":stamp}}}
    def run_adapter(self):
        return adapt(self.c,self.feed,{"nfl:2":"gsis-2"},{"1":"game-1"},self.now,self.start)
    def test_out(self):
        self.assertEqual(self.run_adapter()["injury"],"uncertain")
    def test_missing(self):
        self.feed["reports"]={}
        self.assertEqual(self.run_adapter()["injury"],"unknown")
    def test_wrong_game(self):
        self.feed["reports"]["gsis-2"]["gameId"]="other"
        with self.assertRaises(ValueError): self.run_adapter()
    def test_stale(self):
        self.feed["diagnostics"]["source_updated_at"]=(self.now-timedelta(hours=2)).isoformat()
        with self.assertRaises(ValueError): self.run_adapter()
    def test_future(self):
        self.feed["reports"]["gsis-2"]["reportedAt"]=(self.now+timedelta(minutes=1)).isoformat()
        with self.assertRaises(ValueError): self.run_adapter()
    def test_unavailable(self):
        self.feed["diagnostics"]["status"]="unavailable"
        with self.assertRaises(ValueError): self.run_adapter()
