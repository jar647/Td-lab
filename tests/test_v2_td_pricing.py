import unittest
from datetime import datetime,timedelta,timezone
from dataclasses import replace
from scripts.v2_market_contracts import Contract,Quote
from scripts.v2_td_pricing import diagnose,two_way

class TDPricingTests(unittest.TestCase):
    def test_one_sided(self):
        r=diagnose(200,[150,160,170])
        self.assertTrue(r["better_than_all_references"])
        self.assertEqual(r["status"],"PASS")
        self.assertIsNone(r["expected_return"])
        self.assertIsNone(r["fair_probability"])
    def test_insufficient(self):
        self.assertFalse(diagnose(200,[150,160])["better_than_all_references"])
    def test_invalid(self):
        with self.assertRaises(ValueError):
            diagnose(200,[0])
    def test_two_way(self):
        now=datetime(2026,12,30,18,tzinfo=timezone.utc)
        c=Contract("NFL","1","player_anytime_td","nfl:1",None,"full","synthetic","yes")
        q=Quote(c,"hardrock",now,now+timedelta(hours=1),200,-250,True)
        refs=[replace(q,book=b,price=150,opposite_price=-150) for b in ("draftkings","fanduel","betmgm")]
        self.assertAlmostEqual(two_way(q,refs,now)["conditional_probability"],.4)
        with self.assertRaises(ValueError):
            two_way(replace(q,contract=replace(c,market="player_1st_td")),refs,now)
