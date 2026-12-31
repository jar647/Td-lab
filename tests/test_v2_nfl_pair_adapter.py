import unittest
from datetime import datetime,timezone,timedelta
from scripts.v2_nfl_pair_adapter import normalize_pairs
from scripts.v2_slate import analyze

class NFLPairTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,31,tzinfo=timezone.utc)
        t=self.now.isoformat()
        self.row=dict(capture_id="a",event_id="1",player_id="nfl:2",market="player_receptions",book="hardrock",line=5.5,over_price=120,under_price=-140,tipoff=(self.now+timedelta(hours=1)).isoformat(),captured_at=t,over_seen_at=t,under_seen_at=t)
    def test_pair(self):
        q=normalize_pairs([self.row],self.now,"fixture")
        self.assertEqual(len(q),2)
        self.assertEqual(q[0].contract.sport,"NFL")
    def test_mixed_receipt(self):
        with self.assertRaises(ValueError): normalize_pairs([self.row,dict(self.row,capture_id="b")],self.now,"fixture")
    def test_missing_settlement(self):
        with self.assertRaises(ValueError): normalize_pairs([self.row],self.now,"")
    def test_future(self):
        self.row["captured_at"]=(self.now+timedelta(seconds=1)).isoformat()
        self.assertEqual(normalize_pairs([self.row],self.now,"fixture"),[])
    def test_slate(self):
        rows=[self.row]+[dict(self.row,book=b,over_price=-110,under_price=-110) for b in ("draftkings","fanduel","betmgm")]
        r=analyze(normalize_pairs(rows,self.now,"fixture"),self.now)
        self.assertEqual(len(r["research_candidates"]),1)
        self.assertEqual(r["plays"],[])
