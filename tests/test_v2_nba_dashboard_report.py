import unittest
from copy import deepcopy
from datetime import datetime,timezone
import json
from pathlib import Path
from scripts.v2_nba_dashboard_report import build_report,waiting,COUNTS
from scripts.v2_nba_prop_markets import SUPPORTED_NBA_MARKETS
from scripts.nba_crossbook_coverage_probe import BOOKS

NOW=datetime(2027,1,1,15,tzinfo=timezone.utc)
def fixture():
    m={"fresh_pairs":4,"pairs_per_book":{b:int(b!="pinnacle") for b in BOOKS},
       "hardrock_contracts":1,"exact_three_peer_contracts":1,"synchronized_contracts":1,
       "insufficient_peers":0,"incompatible_or_ambiguous":0}
    return {"status":"RESEARCH_ONLY","capture_status":"PRIVATE_EXPANDED_CAPTURE_VERIFIED",
            "provider_requests":0,"db_requests":0,"promotion":False,"plays":[],
            "research":{"tickets":[{"player":"PRIVATE_NAME","odds":-115,"id":"PRIVATE_ID"}]},
            "coverage":{"status":"PRIVATE_COVERAGE_ONLY","promotion":False,"settlement_verified":False,
                        "provider_requests":0,"db_requests":0,"plays":[],
                        "markets":{key:deepcopy(m) for key in SUPPORTED_NBA_MARKETS}}}

class DashboardReportTests(unittest.TestCase):
    def test_public_waiting_is_not_a_zero_sample(self):
        self.assertEqual(waiting(),{"schema":"nba-v2-coverage-v2","state":"WAITING_FOR_LIVE_PILOT","reported_at":None,"markets":None,"promotion":False})
        self.assertIsNone(waiting()["markets"])

    def test_published_aggregate_is_strict_and_matches_verified_pilot(self):
        public=json.loads(Path("data/nba-v2-coverage.json").read_text())
        pilot=fixture()
        pilot["coverage"]["markets"]=public["markets"]
        self.assertEqual(public,build_report(pilot,reported_at=datetime.fromisoformat(public["reported_at"])))
        self.assertEqual([sum(m[k] for m in public["markets"].values()) for k in ("fresh_pairs","hardrock_contracts","exact_three_peer_contracts","synchronized_contracts")],[3663,1055,455,445])

    def test_strict_projection_no_sensitive_data(self):
        result=build_report(fixture(),reported_at=NOW)
        self.assertEqual(result["state"],"COVERAGE_RECORDED")
        self.assertEqual(len(result["markets"]),14)
        self.assertFalse(result["promotion"])
        for secret in ("PRIVATE_NAME","PRIVATE_ID","-115","tickets"):
            self.assertNotIn(secret,json.dumps(result))
        self.assertEqual(result["markets"]["player_points"]["synchronized_contracts"],1)

    def test_malformed_and_inconsistent_data_never_publish(self):
        for mutate in (
            lambda p:p.update(promotion=True),lambda p:p.update(capture_status="HELD"),
            lambda p:p["coverage"].update(settlement_verified=True),
            lambda p:p["coverage"]["markets"].pop("player_points"),
            lambda p:p["coverage"]["markets"].pop("h2h"),
            lambda p:p["coverage"]["markets"]["player_points"].update(fresh_pairs=True),
            lambda p:p["coverage"]["markets"]["player_points"].update(fresh_pairs=5),
            lambda p:p["coverage"]["markets"]["player_points"].update(synchronized_contracts=2),
            lambda p:p["coverage"]["markets"]["player_points"].update(private_price=-110)):
            x=fixture();mutate(x)
            with self.assertRaises(ValueError):build_report(x,reported_at=NOW)
