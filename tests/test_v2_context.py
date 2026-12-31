import unittest
from dataclasses import replace
from datetime import datetime,timezone,timedelta
from scripts.v2_context import Context,validate_context
from scripts.v2_market_contracts import Contract

class ContextTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,31,12,tzinfo=timezone.utc)
        self.start=self.now+timedelta(hours=1)
        self.c=Contract("NBA","1","player_points","nba:2",None,"full","test","over")
        self.ctx=Context("NBA","1","nba:2","fixture",self.now-timedelta(minutes=10),self.now,"uncertain","confirmed","unknown")
    def check(self,c):
        return validate_context(self.c,c,self.now,self.start,{"fixture"})
    def test_valid(self):
        self.assertEqual(self.check(self.ctx)["injury"],"uncertain")
    def test_identity(self):
        with self.assertRaises(ValueError): self.check(replace(self.ctx,participant="nba:3"))
    def test_future(self):
        with self.assertRaises(ValueError): self.check(replace(self.ctx,retrieved=self.now+timedelta(seconds=1)))
    def test_stale(self):
        with self.assertRaises(ValueError): self.check(replace(self.ctx,published=self.now-timedelta(hours=7)))
    def test_source(self):
        with self.assertRaises(ValueError): self.check(replace(self.ctx,source="unknown"))
    def test_after_start(self):
        with self.assertRaises(ValueError): validate_context(self.c,self.ctx,self.start,self.start,{"fixture"})
