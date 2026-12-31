import unittest
from datetime import datetime,timezone,timedelta
from decimal import Decimal
from scripts.v2_market_contracts import Contract,Quote
from scripts.v2_parlay_pricing import TicketQuote
from scripts.v2_parlay_pipeline import run

class PipelineTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,31,tzinfo=timezone.utc)
        self.pool=[(Quote(Contract("NBA","1","player_points",p,Decimal("10.5"),"full","fixture","over"),"hardrock",self.now,self.now+timedelta(hours=1),-110,-110,True),.1) for p in ("a","b")]
    def quote(self,c): return TicketQuote(c,"hardrock",500,self.now)
    def draws(self,c): return [{"id":i,"outcomes":{k:"win" if i<300 else "loss" for k in c}} for i in range(1000)]
    def test_integrated(self):
        r=run(self.pool,self.now,self.quote,self.draws,legs=2,kind="SGP")
        t=r["tickets"][0]
        self.assertAlmostEqual(t["joint"]["all_win_probability"],.3)
        self.assertTrue(t["diagnostics"]["target_range"])
        self.assertGreater(t["research_lower_return"],0)
        self.assertEqual(r["plays"],[])
    def test_no_quote(self):
        r=run(self.pool,self.now,lambda c:None,lambda c:self.fail("No draws needed"),legs=2,kind="SGP")
        self.assertIn("ACTUAL_TICKET_QUOTE_REQUIRED",r["tickets"][0]["diagnostics"]["reasons"])
    def test_bad_draws(self):
        r=run(self.pool,self.now,self.quote,lambda c:[],legs=2,kind="SGP")
        self.assertIn("error",r["tickets"][0])
        self.assertEqual(r["plays"],[])
    def test_no_candidates(self):
        self.assertEqual(run([],self.now,self.quote,self.draws,legs=2,kind="ANY")["tickets"],[])
