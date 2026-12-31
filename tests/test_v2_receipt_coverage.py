import unittest
from datetime import datetime, timedelta, timezone
from scripts.v2_receipt_coverage import audit

class CoverageTests(unittest.TestCase):
    def setUp(self):
        now=datetime(2026,12,30,18,tzinfo=timezone.utc)
        self.rows=[dict(capture_id="receipt1",event_id="123",player_id="nba:456",
            market="player_points",book=b,line=24.5,over_price=-110,under_price=-110,
            captured_at=now.isoformat(),tipoff=(now+timedelta(hours=1)).isoformat(),
            over_seen_at=now.isoformat(),under_seen_at=now.isoformat())
            for b in ("hardrock","draftkings","fanduel","betmgm")]
    def test_coverage(self):
        result=audit(self.rows)
        self.assertEqual(result["target_plus_three_structural"],1)
        self.assertEqual(result["signals_emitted"],0)
        self.assertFalse(result["settlement_verified"])
    def test_no_cross_capture(self):
        self.rows[-1]["capture_id"]="receipt2"
        self.assertEqual(audit(self.rows)["target_plus_three_structural"],0)
    def test_duplicate_book(self):
        self.assertEqual(audit(self.rows[:3]+[self.rows[2]])["target_plus_three_structural"],0)
    def test_line_mismatch(self):
        self.rows[-1]["line"]=25.5
        self.assertEqual(audit(self.rows)["target_plus_three_structural"],0)
    def test_stale(self):
        self.rows[-1]["over_seen_at"]="2026-12-30T17:50:00+00:00"
        result=audit(self.rows)
        self.assertEqual(result["target_plus_three_structural"],0)
        self.assertEqual(result["rejected"]["stale_or_skewed"],1)
    def test_structural_does_not_prove_synchronization(self):
        self.rows[0]["over_seen_at"]="2026-12-30T17:58:00+00:00"
        self.rows[0]["under_seen_at"]="2026-12-30T17:58:00+00:00"
        self.rows[1]["over_seen_at"]="2026-12-30T17:57:00+00:00"
        self.rows[1]["under_seen_at"]="2026-12-30T17:57:00+00:00"
        result=audit(self.rows)
        self.assertEqual(result["target_plus_three_structural"],1)
        self.assertEqual(result["target_plus_three_synchronized"],0)
    def test_synchronized_coverage(self):
        self.assertEqual(audit(self.rows)["target_plus_three_synchronized"],1)
