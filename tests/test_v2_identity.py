import unittest
from dataclasses import replace
from datetime import datetime,timezone,timedelta
from scripts.v2_identity import Identity,build_map

class IdentityTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,31,tzinfo=timezone.utc)
        self.r=Identity("NBA","player","nba:1","42","fixture",self.now)
    def check(self,rows):
        return build_map(rows,"NBA","player",self.now,{"fixture"})
    def test_valid(self):
        self.assertEqual(self.check([self.r,self.r]),{"nba:1":"42"})
    def test_forward_conflict(self):
        with self.assertRaises(ValueError): self.check([self.r,replace(self.r,stats_id="43")])
    def test_reverse_conflict(self):
        with self.assertRaises(ValueError): self.check([self.r,replace(self.r,provider_id="nba:2")])
    def test_future(self):
        with self.assertRaises(ValueError): self.check([replace(self.r,verified_at=self.now+timedelta(seconds=1))])
    def test_source(self):
        with self.assertRaises(ValueError): self.check([replace(self.r,source="unknown")])
    def test_scope(self):
        self.assertEqual(self.check([replace(self.r,sport="NFL")]),{})
