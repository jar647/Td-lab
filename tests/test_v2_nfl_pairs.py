import unittest
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from scripts.v2_nfl_pairs import normalize

class NFLPairTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,30,18,tzinfo=timezone.utc)
        self.events=[dict(id="123",sport_key="football_nfl",commence_time=(self.now+timedelta(hours=1)).isoformat(),bookmakers=[dict(key="hardrock",markets=[dict(key="player_pass_yds",last_update=self.now.isoformat(),line_type="main",outcomes=[dict(name=s,player_id="nfl:123",point=245.5,price=-110,last_seen_at=self.now.isoformat()) for s in ("Over","Under")])])])]
    def rows(self):
        return normalize(self.events,self.now,"receipt1")
    def market(self):
        return self.events[0]["bookmakers"][0]["markets"][0]
    def test_valid(self):
        self.assertEqual(len(self.rows()),1)
        self.assertEqual(self.rows()[0]["line"],245.5)
    def test_mismatched_line(self):
        self.market()["outcomes"][1]["point"]=246.5
        self.assertEqual(self.rows(),[])
    def test_identity(self):
        self.market()["outcomes"][1]["player_id"]="name"
        self.assertEqual(self.rows(),[])
    def test_alternate(self):
        self.market()["outcomes"][1]["line_type"]="alternate"
        self.assertEqual(self.rows(),[])
    def test_stale(self):
        self.market()["last_update"]=(self.now-timedelta(minutes=6)).isoformat()
        self.assertEqual(self.rows(),[])
    def test_ambiguous(self):
        self.market()["outcomes"].append(dict(self.market()["outcomes"][0],price=-120))
        self.assertEqual(self.rows(),[])
    def test_unsupported_book(self):
        self.events[0]["bookmakers"][0]["key"]="fliff"
        self.assertEqual(self.rows(),[])
    def test_started(self):
        self.events[0]["commence_time"]=self.now.isoformat()
        self.assertEqual(self.rows(),[])
    def test_one_sided_td(self):
        self.market()["key"]="player_anytime_td"
        self.assertEqual(self.rows(),[])
