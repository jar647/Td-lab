import unittest
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from scripts.v2_market_contracts import Contract, Quote, compare

class ContractTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,30,18,tzinfo=timezone.utc)
        c=Contract("NBA","event1","points","player1",Decimal("24.5"),"full","standard","over")
        self.target=Quote(c,"hardrock",self.now,self.now+timedelta(hours=1),110,-130,True)
        self.refs=[replace(self.target,book=b,price=-110,opposite_price=-110) for b in ("draftkings","fanduel","betmgm")]
    def test_both_sports(self):
        for sport in ("NBA","NFL"):
            c=replace(self.target.contract,sport=sport)
            self.assertAlmostEqual(compare(replace(self.target,contract=c),[replace(q,contract=c) for q in self.refs],self.now)["conditional_expected_return"],.05)
    def test_mismatch(self):
        for field,value in (("line",Decimal("25.5")),("participant","other"),("event","other"),("period","half"),("settlement","other"),("side","under"),("market","assists")):
            q=replace(self.refs[0],contract=replace(self.target.contract,**{field:value}))
            with self.assertRaises(ValueError):
                compare(self.target,[q,*self.refs[1:]],self.now)
    def test_bad_quotes(self):
        for changes in ({"observed":self.now-timedelta(minutes=6)},{"observed":self.now+timedelta(seconds=1)},{"observed":self.now-timedelta(minutes=3)},{"main_line":False},{"book":"hardrock"},{"book":"fliff"},{"book":"unknown"},{"price":0}):
            with self.assertRaises(ValueError):
                compare(self.target,[replace(self.refs[0],**changes),*self.refs[1:]],self.now)
    def test_duplicates(self):
        self.assertEqual(compare(self.target,self.refs+self.refs,self.now)["reference_count"],3)
        with self.assertRaises(ValueError):
            compare(self.target,self.refs+[replace(self.refs[0],price=-120)],self.now)
    def test_started(self):
        with self.assertRaises(ValueError):
            compare(self.target,self.refs,self.target.start)
