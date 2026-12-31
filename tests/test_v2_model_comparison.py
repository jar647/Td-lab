import unittest
from datetime import datetime,timezone,timedelta
from scripts.v2_model_comparison import compare_models,MODELS

class ComparisonTests(unittest.TestCase):
    def setUp(self):
        self.t=datetime(2026,12,31,tzinfo=timezone.utc)
        self.row=dict(id="1",contract="a",observed=self.t,start=self.t+timedelta(hours=1),final=self.t+timedelta(hours=4),price=120,outcome="win")
        self.f=[dict(model=m,id="1",contract="a",price=120,frozen_at=self.t,probability=.6,selected=m!="v2_ai") for m in MODELS]
    def test_common(self):
        r=compare_models([self.row],self.f,self.t)
        self.assertEqual(r["common"],1)
        self.assertEqual(r["models"]["v2_ai"]["selected"]["stake"],0)
        self.assertFalse(r["promotion"])
    def test_missing(self):
        r=compare_models([self.row],self.f[:-1],self.t)
        self.assertEqual(r["common"],0)
        self.assertEqual(r["excluded"],1)
    def test_price(self):
        self.f[0]["price"]=130
        with self.assertRaises(ValueError): compare_models([self.row],self.f,self.t)
    def test_late(self):
        self.f[0]["frozen_at"]=self.row["final"]
        with self.assertRaises(ValueError): compare_models([self.row],self.f,self.t)
    def test_duplicate(self):
        with self.assertRaises(ValueError): compare_models([self.row],self.f+self.f,self.t)
