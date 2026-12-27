import unittest

from scripts import calibration_capacity_audit as audit


class FakeStore:
    def __init__(self, pages):
        self.pages = pages
        self.queries = []

    def _request(self, path):
        self.queries.append(path)
        offset = int(path.rsplit("offset=", 1)[1])
        limit = int(path.split("limit=", 1)[1].split("&", 1)[0])
        return self.pages[offset:offset + limit]


class CapacityAuditHistoryTests(unittest.TestCase):
    def test_history_audit_uses_lightweight_summary_fields(self):
        rows = [
            {"sport": "basketball_nba", "provider_event_id": "1",
             "commence_time": "2026-12-20T00:00:00+00:00",
             "closing_quote_count": 12, "graded_outcome_count": 30},
            {"sport": "basketball_nba", "provider_event_id": "2",
             "commence_time": "2026-12-19T00:00:00+00:00",
             "closing_quote_count": 0, "graded_outcome_count": 20},
            {"sport": "football_nfl", "provider_event_id": "3",
             "commence_time": "2026-12-18T00:00:00+00:00",
             "closing_quote_count": 4, "graded_outcome_count": 0},
        ]
        store = FakeStore(rows)
        result = audit.history_audit(store)
        self.assertEqual(result["events"], 3)
        self.assertEqual(result["by_sport"], {"basketball_nba": 2, "football_nfl": 1})
        self.assertEqual(result["events_with_grades"], {"basketball_nba": 2})
        self.assertEqual(result["graded_outcomes"], {"basketball_nba": 50})
        self.assertEqual(result["events_with_closing"], {"basketball_nba": 1, "football_nfl": 1})
        self.assertEqual(result["closing_quotes"], {"basketball_nba": 12, "football_nfl": 4})
        self.assertEqual(result["earliest_commence"]["basketball_nba"], "2026-12-19T00:00:00+00:00")
        self.assertEqual(result["latest_commence"]["basketball_nba"], "2026-12-20T00:00:00+00:00")
        self.assertNotIn("closing,", store.queries[0])
        self.assertNotIn("grades,", store.queries[0])


if __name__ == "__main__":
    unittest.main()
