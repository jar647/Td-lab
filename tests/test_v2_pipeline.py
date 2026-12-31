import unittest
from datetime import datetime,timezone,timedelta
from decimal import Decimal
from dataclasses import replace
from scripts.v2_pipeline import run
from scripts.v2_market_contracts import Contract,Quote
from scripts.v2_identity import Identity
from scripts.v2_ai_budget import Budget
from nfl_live_injuries import INJURIES_URL

class PipelineTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,31,tzinfo=timezone.utc)
        self.start=self.now+timedelta(hours=1)
        t=self.now.isoformat()
        self.records=[Identity(s,k,p,q,"fixture",self.now) for s,k,p,q in [("NBA","player","nba:1","42"),("NBA","event","1","game-a"),("NFL","player","nfl:1","gsis-1"),("NFL","event","1","game-b")]]
        self.feeds={"NBA":{"generated_at":t,"injuries":[{"player_id":"42","status":"OUT"}]},"NFL":{"diagnostics":{"status":"ok","source":INJURIES_URL,"observed_at":t,"source_updated_at":t},"reports":{}}}
        self.quotes=[]
        for sport,market in [("NBA","player_points"),("NFL","player_receptions")]:
            c=Contract(sport,"1",market,sport.lower()+":1",Decimal("5.5"),"full","fixture","over")
            q=Quote(c,"hardrock",self.now,self.start,120,-140,True)
            self.quotes.extend([q]+[replace(q,book=b,price=-110,opposite_price=-110) for b in ("draftkings","fanduel","betmgm")])
        self.calls=[]
    def reviewer(self,model,context):
        self.calls.append((model,context))
        return {"flags":["INJURY_UNCERTAINTY" if context["injury"]=="uncertain" else "NO_ADDITIONAL_CONCERN"]}
    def execute(self,budget=Budget(30,50000)):
        return run(self.quotes,self.records,self.feeds,self.now,budget,{"fixture"},self.reviewer)
    def test_both_sports(self):
        r=self.execute()
        self.assertEqual(len(r["reviewed"]),2)
        self.assertEqual(len(self.calls),4)
        self.assertEqual(r["plays"],[])
        self.assertTrue(all(x["decision"]["status"]=="PASS" for x in r["reviewed"]))
    def test_missing_identity(self):
        self.records.pop(0)
        r=self.execute()
        self.assertEqual(len(self.calls),2)
        self.assertIn("AI_CONTEXT_UNAVAILABLE",r["reviewed"][0]["decision"]["reasons"])
    def test_budget(self):
        r=self.execute(Budget(10,50000))
        self.assertEqual(r["deferred"],2)
        self.assertEqual(self.calls,[])
    def test_conflicting_start(self):
        self.quotes[0]=replace(self.quotes[0],start=self.start+timedelta(minutes=1))
        with self.assertRaises(ValueError): self.execute()
