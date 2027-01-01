import unittest
from datetime import datetime, timedelta, timezone
from copy import deepcopy
from scripts.v2_nba_market_coverage_audit import summarize, SQL_PATH
from scripts.v2_nba_prop_markets import SUPPORTED_PROP_MARKETS

NOW=datetime(2027,1,1,15,tzinfo=timezone.utc)


class CoverageAuditTests(unittest.TestCase):
    def setUp(self):
        self.rows=[dict(market=m,board_fetched_at=(NOW-timedelta(days=1)).isoformat(),
            cached_main_sides=2,cached_named_pairs=1,archived_target_contracts=0,
            archived_synchronized_contracts=0,archived_ambiguous_contracts=0)
            for m in SUPPORTED_PROP_MARKETS]
        self.rows[0].update(archived_target_contracts=3,archived_synchronized_contracts=2,
                            archived_ambiguous_contracts=1)

    def test_stale_target_only_never_promotes(self):
        result=summarize(self.rows,now=NOW)
        self.assertEqual(result["board_status"],"STALE_MANIFEST")
        self.assertEqual(result["cached_named_pairs"],11)
        self.assertEqual(result["expanded_cached_named_pairs"],8)
        self.assertEqual(result["archived_synchronized_contracts"],2)
        self.assertEqual(result["expanded_markets_with_synchronized_archive"],0)
        self.assertEqual(result["markets"]["player_points"]["coverage"],"ARCHIVED_SYNCHRONIZED_COVERAGE")
        self.assertEqual(result["markets"]["player_threes"]["coverage"],"TARGET_ONLY_NO_CROSSBOOK_ARCHIVE")
        self.assertFalse(result["promotion"]);self.assertFalse(result["validated"])
        self.assertFalse(result["settlement_verified"]);self.assertEqual(result["plays"],[])

    def test_recent_not_verified_and_missing_manifest(self):
        for row in self.rows: row["board_fetched_at"]=NOW.isoformat()
        self.assertEqual(summarize(self.rows,now=NOW)["board_status"],"RECENT_MANIFEST_QUOTES_NOT_VERIFIED")
        for row in self.rows: row.update(board_fetched_at=None,cached_main_sides=0,cached_named_pairs=0)
        self.assertEqual(summarize(self.rows,now=NOW)["board_status"],"NO_COMPLETE_MANIFEST")

    def test_bad_input_rejected(self):
        for mutate in (lambda rows:rows.pop(),lambda rows:rows.append(rows[0]),
            lambda rows:rows[0].update(market=rows[1]["market"]),
            lambda rows:rows[0].update(price=100),
            lambda rows:rows[0].update(cached_main_sides=True),
            lambda rows:rows[0].update(cached_named_pairs=3),
            lambda rows:rows[0].update(archived_synchronized_contracts=3),
            lambda rows:rows[0].update(board_fetched_at=None),
            lambda rows:rows[0].update(board_fetched_at=(NOW+timedelta(seconds=1)).isoformat()),
            lambda rows:rows[0].update(board_fetched_at=(NOW-timedelta(days=2)).isoformat())):
            with self.subTest(mutate=mutate):
                rows=deepcopy(self.rows);mutate(rows)
                with self.assertRaises(ValueError):summarize(rows,now=NOW)

    def test_sql_registry_and_unique_maximum_peer_window(self):
        text=SQL_PATH.read_text()
        for m in SUPPORTED_PROP_MARKETS:
            self.assertIn("('"+m+"')",text)
        self.assertIn("compatible_triples in(1,4)",text)
        self.assertIn("compatible_triples in(2,3)",text)
        self.assertIn("interval '5 minutes'",text)
        self.assertIn("interval '2 minutes'",text)
        # SQL is an aggregate SELECT only; no mutation or persistent view.
        self.assertNotRegex(text.lower(),r"\b(insert|update|delete|create|alter|drop|truncate)\s")
