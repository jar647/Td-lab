import unittest
from datetime import datetime,timezone,timedelta
from scripts.v2_market_contracts import Contract
from scripts.v2_nba_context_adapter import adapt

class AdapterTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,31,12,tzinfo=timezone.utc)
        self.start=self.now+timedelta(hours=1)
        self.c=Contract("NBA","1","player_points","nba:2",None,"full","test","over")
        self.feed={"generated_at":self.now.isoformat(),"injuries":[{"player_id":"42","status":"QUESTIONABLE"}]}
    def run_adapter(self,mapping=None):
        return adapt(self.c,self.feed,{"nba:2":"42"} if mapping is None else mapping,self.now,self.start)
    def test_uncertain(self):
        self.assertEqual(self.run_adapter(),{"injury":"uncertain","lineup":"unknown","role":"unknown"})
    def test_missing(self):
        self.feed["injuries"]=[]
        self.assertEqual(self.run_adapter()["injury"],"unknown")
    def test_ambiguous(self):
        with self.assertRaises(ValueError): self.run_adapter({"nba:2":"42","nba:3":"42"})
    def test_no_mapping(self):
        with self.assertRaises(ValueError): self.run_adapter({})
    def test_stale(self):
        self.feed["generated_at"]=(self.now-timedelta(hours=7)).isoformat()
        with self.assertRaises(ValueError): self.run_adapter()
    def test_active_not_confirmed(self):
        self.feed["injuries"][0]["status"]="ACTIVE"
        self.assertEqual(self.run_adapter()["injury"],"unknown")
