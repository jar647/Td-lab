import unittest
from datetime import datetime,timezone,timedelta
from scripts.v2_backtest_metrics import evaluate

class MetricsTests(unittest.TestCase):
    def setUp(self):
        self.t=datetime(2026,12,31,tzinfo=timezone.utc)
        self.row=dict(id="1",contract="a",observed=self.t,start=self.t+timedelta(hours=1),final=self.t+timedelta(hours=4),probability=.6,price=120,outcome="win")
    def test_roi(self):
        rows=[self.row,dict(self.row,id="2",outcome="loss"),dict(self.row,id="3",outcome="push"),dict(self.row,id="4",outcome="void")]
        r=evaluate(rows,self.t)
        self.assertAlmostEqual(r["roi"],.2/3)
        self.assertEqual(r["decisive"],2)
        self.assertAlmostEqual(r["brier"],.26)
    def test_clv(self):
        r=evaluate([dict(self.row,closing=dict(observed=self.t,contract="a",price=-110,opposite_price=-110))],self.t)
        self.assertAlmostEqual(r["mean_fair_clv"],.1)
    def test_post_start(self):
        with self.assertRaises(ValueError): evaluate([dict(self.row,observed=self.row["start"])],self.t)
    def test_duplicate(self):
        with self.assertRaises(ValueError): evaluate([self.row,self.row],self.t)
    def test_wrong_close(self):
        with self.assertRaises(ValueError): evaluate([dict(self.row,closing=dict(observed=self.t,contract="b",price=-110,opposite_price=-110))],self.t)
    def test_cutoff(self):
        with self.assertRaises(ValueError): evaluate([self.row],self.t+timedelta(seconds=1))
