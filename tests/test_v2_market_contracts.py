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
    def test_two_side_interval_full_window(self):
        t=self.now-timedelta(minutes=2)
        target=replace(self.target,observed=t,last_observed=t)
        refs=[replace(q,observed=t-timedelta(minutes=1),last_observed=t) for q in self.refs]
        refs[-1]=replace(refs[-1],observed=t,last_observed=t+timedelta(minutes=2))
        with self.assertRaises(ValueError):
            compare(target,refs,self.now)
    def test_unique_largest_window_excludes_outlier(self):
        t=self.now-timedelta(minutes=2)
        target=replace(self.target,observed=t)
        refs=[replace(q,observed=t-timedelta(minutes=1)) for q in self.refs]
        refs.append(replace(self.refs[0],book="pinnacle",observed=self.now))
        self.assertEqual(compare(target,refs,self.now)["reference_count"],3)
    def test_equally_large_windows_are_ambiguous(self):
        t=self.now-timedelta(minutes=2)
        target=replace(self.target,observed=t)
        refs=[replace(q,observed=t) for q in self.refs]
        refs[0]=replace(refs[0],observed=t-timedelta(minutes=2))
        refs.append(replace(refs[0],book="pinnacle",observed=self.now))
        with self.assertRaises(ValueError):
            compare(target,refs,self.now)
    def test_invalid_side_timestamp(self):
        for end in (self.now+timedelta(seconds=1),self.now-timedelta(seconds=1),datetime(2026,12,30)):
            with self.assertRaises(ValueError):
                compare(replace(self.target,last_observed=end),self.refs,self.now)
