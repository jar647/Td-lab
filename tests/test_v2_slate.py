import unittest
from datetime import datetime,timedelta,timezone
from decimal import Decimal
from dataclasses import replace
from scripts.v2_market_contracts import Contract,Quote
from scripts.v2_slate import analyze

class SlateTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,30,18,tzinfo=timezone.utc)
    def group(self,sport,price,event):
        c=Contract(sport,event,"totals","game",Decimal("45.5"),"full","synthetic","Over")
        q=Quote(c,"hardrock",self.now,self.now+timedelta(hours=1),price,-130,True)
        return [q]+[replace(q,book=b,price=-110,opposite_price=-110) for b in ("draftkings","fanduel","betmgm")]
    def test_rank_both_sports(self):
        r=analyze(self.group("NBA",110,"1")+self.group("NFL",120,"2"),self.now)
        self.assertEqual(r["contracts_examined"],2)
        self.assertEqual([x["contract"].sport for x in r["research_candidates"]],["NFL","NBA"])
        self.assertEqual(r["plays"],[])
        self.assertEqual(r["status"],"RESEARCH_ONLY")
    def test_no_edge(self):
        r=analyze(self.group("NFL",-110,"1"),self.now)
        self.assertEqual(r["research_candidates"],[])
        self.assertEqual(r["rejected"]["research_gate"],1)
    def test_missing_reference(self):
        r=analyze(self.group("NBA",120,"1")[:-1],self.now)
        self.assertEqual(r["research_candidates"],[])
        self.assertEqual(r["rejected"]["invalid_or_insufficient_comparison"],1)
    def test_conflicting_target(self):
        g=self.group("NBA",120,"1")
        r=analyze(g+[replace(g[0],price=130)],self.now)
        self.assertEqual(r["rejected"]["missing_or_ambiguous_target"],1)
    def test_empty(self):
        self.assertEqual(analyze([],self.now)["plays"],[])
