import datetime as dt
import json
import unittest
from scripts.v2_nba_binding_readiness import probe
from scripts.propline_store import StoreUnavailable

NOW=dt.datetime.now(dt.timezone.utc)
class Store:
    def __init__(self,responses): self.responses=list(responses);self.calls=[]
    def _request(self,path):
        self.calls.append(path);r=self.responses.pop(0)
        if isinstance(r,Exception):raise r
        return r
def manifest(age=0):
    return [{"sport":"basketball_nba","fetched_at":(NOW-dt.timedelta(minutes=age)).isoformat(),"quote_count":10}]
class ReadinessTest(unittest.TestCase):
    def test_one_metadata_read(self):
        s=Store([manifest()]);r=probe(s,clock=lambda:NOW)
        self.assertEqual(r["status"],"REST_AVAILABLE_FRESH_BOARD")
        self.assertEqual(r["db_reads"],1);self.assertFalse(r["research_table_read_verified"])
        self.assertEqual(r["db_writes"],0);self.assertEqual(r["provider_requests"],0)
    def test_stale_not_reported_fresh(self):
        s=Store([manifest(6)]);self.assertEqual(probe(s,clock=lambda:NOW)["status"],"REST_AVAILABLE_BOARD_MISSING_OR_STALE")
    def test_research_table_probe_no_private_output(self):
        s=Store([manifest(),[{"forecast_id":"a"*64}]]);r=probe(s,True,lambda:NOW)
        self.assertTrue(r["research_table_read_verified"]);self.assertEqual(r["db_reads"],2)
        self.assertNotIn("a"*64,json.dumps(r));self.assertIn("limit=1",s.calls[1])
    def test_blocked_no_second_read(self):
        s=Store([StoreUnavailable("Private store HTTP 402")])
        with self.assertRaises(StoreUnavailable):probe(s,True,lambda:NOW)
        self.assertEqual(len(s.calls),1)
    def test_invalid_manifest_or_table_response(self):
        with self.assertRaises(ValueError):probe(Store([manifest(-1)]),clock=lambda:NOW)
        with self.assertRaises(ValueError):probe(Store([manifest(),[{"forecast_id":"a"*64,"price":-110}]]),True,lambda:NOW)
