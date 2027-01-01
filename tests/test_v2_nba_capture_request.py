import datetime as dt
import unittest

from scripts.v2_nba_capture_request import request, requested_day


class CaptureRequestTests(unittest.TestCase):
    def test_new_york_day_boundary(self):
        time = dt.datetime(2027, 1, 1, 4, 59, tzinfo=dt.timezone.utc)
        self.assertEqual(requested_day("2026-12-31", time), "2026-12-31")
        with self.assertRaises(ValueError):
            requested_day("2027-01-01", time)
        time += dt.timedelta(minutes=1)
        self.assertEqual(requested_day("2027-01-01", time), "2027-01-01")

    def test_summer_day_boundary(self):
        time = dt.datetime(2027, 7, 1, 4, 0, tzinfo=dt.timezone.utc)
        self.assertEqual(requested_day("2027-07-01", time), "2027-07-01")

    def test_null_never_requests_capture(self):
        self.assertIsNone(request({"basketball_date": None, "attempt": 0},
                                  dt.datetime.now(dt.timezone.utc)))

    def test_valid_repeat_request(self):
        now = dt.datetime(2027, 1, 1, 18, 0, tzinfo=dt.timezone.utc)
        for attempt in (1, 2):
            self.assertEqual(request({"basketball_date": "2027-01-01", "attempt": attempt}, now), "2027-01-01")

    def test_invalid_requests_fail_closed(self):
        time = dt.datetime(2027, 1, 1, 18, 0, tzinfo=dt.timezone.utc)
        for obj in ({}, {"basketball_date": None, "attempt": True},
                    {"basketball_date": None, "attempt": 1},
                    {"basketball_date": "2027-01-01", "attempt": 0},
                    {"basketball_date": "2027-01-02", "attempt": 1},
                    {"basketball_date": "2027-01-32", "attempt": 1},
                    {"basketball_date": "2027-1-1", "attempt": 1}):
            with self.subTest(obj=obj), self.assertRaises(ValueError):
                request(obj, time)


if __name__ == "__main__":
    unittest.main()
