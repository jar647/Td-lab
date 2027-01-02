import unittest
from datetime import datetime, timedelta, timezone
from nfl_season import resolve_nfl_season


class NFLSeasonTests(unittest.TestCase):
    def test_fall_and_postseason_share_season(self):
        for timestamp, expected in [
            ("2026-12-31T23:59:59+00:00", 2026),
            ("2027-01-01T00:00:00+00:00", 2026),
            ("2027-01-02T14:00:00+00:00", 2026),
            ("2027-02-28T23:59:59+00:00", 2026),
            ("2027-03-01T00:00:00+00:00", 2027),
            ("2027-09-01T00:00:00+00:00", 2027),
            ("2028-02-29T23:00:00+00:00", 2027),
        ]:
            with self.subTest(timestamp=timestamp):
                self.assertEqual(resolve_nfl_season(datetime.fromisoformat(timestamp)), expected)

    def test_explicit_historical_override_preserved(self):
        now = datetime(2027, 1, 2, tzinfo=timezone.utc)
        self.assertEqual(resolve_nfl_season(now, "2024"), 2024)
        self.assertEqual(resolve_nfl_season(now, "2027"), 2027)
        with self.assertRaises(ValueError):
            resolve_nfl_season(now, "")

    def test_utc_boundary(self):
        eastern = timezone(timedelta(hours=-5))
        self.assertEqual(resolve_nfl_season(datetime(2027, 2, 28, 20, tzinfo=eastern)), 2027)
        with self.assertRaises(ValueError):
            resolve_nfl_season(datetime(2027, 1, 2))
