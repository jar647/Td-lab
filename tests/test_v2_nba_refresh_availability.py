import datetime as dt
import hashlib
import json
import pathlib
import tempfile
import unittest
from unittest.mock import patch

from scripts import v2_nba_refresh_availability as refresh

class RefreshAvailabilityTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.destination = pathlib.Path(self.temp.name) / 'fresh.json'
        self.diagnosis = {"status":"STALE_NEAR_TIP_HOLD_VERIFIED", "starts_at":(dt.datetime.now(dt.timezone.utc)+dt.timedelta(hours=1)).isoformat()}
        self.body = json.dumps({"injuries":[{"team":{"displayName":"Example"},"injuries":[{"athlete":{"id":str(i),"displayName":f"Example {i}"},"status":"Out"} for i in range(5)]}]})
    def test_one_request_and_real_receipt(self):
        before = dt.datetime.now(dt.timezone.utc)
        with patch.object(refresh, "fetch", return_value=self.body) as fetch:
            refresh.refresh(self.diagnosis,self.destination)
            fetch.assert_called_once_with(refresh.ESPN)
        after = dt.datetime.now(dt.timezone.utc)
        data = json.loads(self.destination.read_text())
        self.assertEqual(len(data["injuries"]), 5)
        self.assertEqual(data["response_sha256"], hashlib.sha256(self.body.encode()).hexdigest())
        self.assertTrue(before <= dt.datetime.fromisoformat(data["generated_at"]) <= after)
    def test_near_tip_never_pulls(self):
        self.diagnosis["starts_at"] = (dt.datetime.now(dt.timezone.utc)+dt.timedelta(minutes=10)).isoformat()
        with patch.object(refresh, "fetch") as fetch:
            with self.assertRaises(ValueError):
                refresh.refresh(self.diagnosis,self.destination)
            fetch.assert_not_called()
        self.assertFalse(self.destination.exists())
    def test_outside_critical_window_never_pulls(self):
        self.diagnosis["starts_at"] = (dt.datetime.now(dt.timezone.utc)+dt.timedelta(minutes=91)).isoformat()
        with patch.object(refresh, "fetch") as fetch:
            with self.assertRaises(ValueError):
                refresh.refresh(self.diagnosis,self.destination)
            fetch.assert_not_called()
        self.assertFalse(self.destination.exists())
    def test_incomplete_and_malformed_held(self):
        for body in ('{"injuries":[]}', 'not json', self.body.replace('"Out"', '""')):
            with self.subTest(body=body), patch.object(refresh, "fetch", return_value=body) as fetch:
                with self.assertRaises(ValueError):
                    refresh.refresh(self.diagnosis,self.destination)
                fetch.assert_called_once_with(refresh.ESPN)
                self.assertFalse(self.destination.exists())
    def test_source_failure_not_relabelled_fresh(self):
        with patch.object(refresh, "fetch", side_effect=TimeoutError) as fetch:
            with self.assertRaises(TimeoutError):
                refresh.refresh(self.diagnosis,self.destination)
            fetch.assert_called_once_with(refresh.ESPN)
        self.assertFalse(self.destination.exists())

if __name__ == '__main__':
    unittest.main()
