import unittest
from datetime import datetime, timedelta, timezone
from scripts.v2_nba_pair_adapter import normalize_pairs, comparisons

class AdapterTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,30,18,tzinfo=timezone.utc)
        self.rows=[dict(capture_id="receipt1",event_id="123",player_id="nba:456",market="player_points",
            book=b,line=24.5,over_price=110 if b=="hardrock" else -110,
            under_price=-130 if b=="hardrock" else -110,
            tipoff=(self.now+timedelta(hours=1)).isoformat(),
            captured_at=self.now.isoformat(),over_seen_at=self.now.isoformat(),
            under_seen_at=self.now.isoformat()) for b in ("hardrock","draftkings","fanduel","betmgm")]
    def test_settlement_required(self):
        with self.assertRaises(ValueError):
            normalize_pairs(self.rows,self.now,None)
    def test_both_sides(self):
        quotes=normalize_pairs(self.rows,self.now,"synthetic-test-only")
        self.assertEqual(len(quotes),8)
        result=dict(comparisons(quotes,self.now))
        self.assertEqual(len(result),2)
        over=next(v for k,v in result.items() if k.side=="over")
        self.assertAlmostEqual(over["conditional_expected_return"],.05)
    def test_bad_identity_and_future_capture(self):
        for changes in ({"player_id":"name"},{"book":"fliff"},{"captured_at":(self.now+timedelta(seconds=1)).isoformat()}):
            rows=[dict(self.rows[0],**changes),*self.rows[1:]]
            self.assertEqual(comparisons(normalize_pairs(rows,self.now,"synthetic-test-only"),self.now),[])
    def test_stale_side(self):
        rows=[dict(self.rows[0],over_seen_at=(self.now-timedelta(minutes=6)).isoformat()),*self.rows[1:]]
        self.assertEqual(comparisons(normalize_pairs(rows,self.now,"synthetic-test-only"),self.now),[])
    def test_mixed_receipts(self):
        for receipt in ("receipt2",None):
            rows=[dict(self.rows[0],capture_id=receipt),*self.rows[1:]]
            with self.assertRaises(ValueError):
                normalize_pairs(rows,self.now,"synthetic-test-only")
    def test_full_pair_timestamp_preserved_and_generator_supported(self):
        start=self.now-timedelta(seconds=30)
        rows=[dict(r,over_seen_at=start.isoformat()) for r in self.rows]
        q=normalize_pairs(iter(rows),self.now,"synthetic-test-only")
        self.assertEqual(len(q),8)
        self.assertEqual(q[0].observed,start)
        self.assertEqual(q[0].last_observed,self.now)
    def test_mixed_capture_times_not_combined(self):
        rows=[dict(self.rows[0],captured_at=(self.now-timedelta(seconds=1)).isoformat(),over_seen_at=(self.now-timedelta(seconds=1)).isoformat(),under_seen_at=(self.now-timedelta(seconds=1)).isoformat()),*self.rows[1:]]
        self.assertEqual(normalize_pairs(rows,self.now,"synthetic-test-only"),[])
