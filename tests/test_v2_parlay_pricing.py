import unittest
from datetime import datetime,timezone,timedelta
from decimal import Decimal
from dataclasses import replace
from scripts.v2_market_contracts import Contract,Quote
from scripts.v2_parlay_pricing import TicketQuote,evaluate

class ParlayTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,31,tzinfo=timezone.utc)
        self.legs=[Quote(Contract("NBA","1","player_points",p,Decimal("10.5"),"full","fixture","over"),"hardrock",self.now,self.now+timedelta(hours=1),-110,-110,True) for p in ("a","b")]
        self.quote=TicketQuote(tuple(q.contract for q in self.legs),"hardrock",500,self.now)
    def test_missing_quote(self):
        self.assertIn("ACTUAL_TICKET_QUOTE_REQUIRED",evaluate(self.legs,None,self.now)["reasons"])
    def test_sgp(self):
        r=evaluate(self.legs,self.quote,self.now,.2)
        self.assertEqual(r["kind"],"SGP")
        self.assertAlmostEqual(r["all_win_return_assuming_other_outcomes_lose"],.2)
        self.assertIsNone(r["expected_return"])
        self.assertEqual(r["status"],"PASS")
    def test_duplicate(self):
        with self.assertRaises(ValueError): evaluate([self.legs[0]]*2,None,self.now)
    def test_duplicate_player(self):
        q=self.legs[0]
        with self.assertRaises(ValueError): evaluate([q,replace(q,contract=replace(q.contract,market="player_assists"))],None,self.now)
    def test_wrong_quote(self):
        with self.assertRaises(ValueError): evaluate(self.legs,replace(self.quote,book="fanduel"),self.now)
    def test_stale_quote(self):
        with self.assertRaises(ValueError): evaluate(self.legs,replace(self.quote,observed=self.now-timedelta(minutes=3)),self.now)
    def test_combined_quote_cannot_predate_leg_pair(self):
        first=self.now-timedelta(minutes=1)
        last=self.now-timedelta(seconds=10)
        legs=[replace(q,observed=first,last_observed=last) for q in self.legs]
        with self.assertRaises(ValueError):
            evaluate(legs,replace(self.quote,observed=first),self.now)
        self.assertEqual(evaluate(legs,replace(self.quote,observed=last),self.now)["status"],"PASS")
    def test_future_side_timestamp_rejected(self):
        legs=[replace(self.legs[0],last_observed=self.now+timedelta(seconds=1)),self.legs[1]]
        with self.assertRaises(ValueError):
            evaluate(legs,None,self.now)
