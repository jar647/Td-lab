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


class GameForwardAuditTests(unittest.TestCase):
    def test_scheduled_forecasts_match_committed_ledger_not_interactive_table(self):
        entries = [
            {"entry_key": "e1", "sport": "NBA", "model_version": "nba-v1", "cohort": "scheduled_primary",
             "market": "h2h", "game_id": "g1", "forecast_ref": "key-graded", "tipoff": "2026-12-20T00:00:00+00:00",
             "forecast_at": "2026-12-19T00:00:00+00:00"},
            {"entry_key": "e2", "sport": "NBA", "model_version": "nba-v1", "cohort": "scheduled_primary",
             "market": "spreads", "game_id": "g2", "forecast_ref": "key-pending", "tipoff": "2026-12-20T00:00:00+00:00",
             "forecast_at": "2026-12-19T00:00:00+00:00"},
        ]
        class Store:
            def _request(self, path):
                if "prop_shop_game_forward_markets" in path:
                    return entries
                return []
        ledger = {"records": [
            {"key": "key-graded", "sport": "NBA", "mode": "ui-strength", "draws": 100000,
             "forecast": {"basis": "simulated-score-v1"}, "grade": {"actual": {"home": 110, "away": 100}}},
            {"key": "key-pending", "sport": "NBA", "mode": "ui-strength", "draws": 100000,
             "forecast": {"basis": "simulated-score-v1"}, "grade": {}},
        ]}
        result = audit.game_forward_audit(Store(), audit.dt.datetime(2026, 12, 27, tzinfo=audit.dt.timezone.utc), ledger)
        groups = {g["market"]: g for g in result["groups"]}
        self.assertEqual(groups["h2h"]["matched_forecast"], 1)
        self.assertEqual(groups["h2h"]["graded"], 1)
        self.assertEqual(groups["h2h"]["pending_past_tipoff"], 0)
        self.assertEqual(groups["spreads"]["matched_forecast"], 1)
        self.assertEqual(groups["spreads"]["graded"], 0)
        self.assertEqual(groups["spreads"]["pending_past_tipoff"], 1)


if __name__ == "__main__":
    unittest.main()
