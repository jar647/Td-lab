import datetime as dt
import json
from types import SimpleNamespace
import unittest
from scripts.v2_nba_ats_audit import run,MAX_ENTRIES,safe_failure
from scripts.propline_store import StoreUnavailable

class Store:
    def __init__(self,rows):
        self.rows=rows
        self.calls=[]
    def _request(self,path):
        self.calls.append(path)
        return self.rows

class PrivateAuditTests(unittest.TestCase):
    def test_real_node_empty_read(self):
        s=Store([])
        r=run(s,{"records":[]},dt.datetime.now(dt.timezone.utc))
        self.assertEqual(r["coverage"]["spread_entries"],0)
        self.assertEqual(r["db_reads"],1)
        self.assertEqual(r["provider_requests"],0)
        self.assertIn("sport=eq.NBA",s.calls[0])
        self.assertIn("market=eq.spreads",s.calls[0])
    def test_cap_does_not_truncate(self):
        r=run(Store([{}]*(MAX_ENTRIES+1)),{"records":[]},dt.datetime.now(dt.timezone.utc))
        self.assertEqual(r["status"],"PRIVATE_AUDIT_LIMIT_OR_UNAVAILABLE")
    def test_no_raw_result_export(self):
        def runner(*a,**k):
            return SimpleNamespace(returncode=0,stdout=json.dumps({"version":"nba-ats-calibration-research-v1","status":"SETTLEMENT_UNVERIFIED","groups":[{"price":-123}]}))
        with self.assertRaises(ValueError):
            run(Store([]),{"records":[]},dt.datetime.now(dt.timezone.utc),runner)
    def test_safe_failure_categories(self):
        self.assertEqual(safe_failure(StoreUnavailable("Private store HTTP 402")),"PRIVATE_STORE_HTTP_402")
        self.assertEqual(safe_failure(StoreUnavailable("private quote -123")),"PRIVATE_STORE_TRANSPORT_OR_RESPONSE_UNAVAILABLE")
        self.assertEqual(safe_failure(ValueError("private quote -123")),"AUDIT_INPUT_OR_RESULT_INVALID")
    def test_no_raw_stderr(self):
        def runner(*a,**k):
            return SimpleNamespace(returncode=1,stdout="",stderr="private price")
        with self.assertRaisesRegex(ValueError,"Private audit evaluation failed"):
            run(Store([]),{"records":[]},dt.datetime.now(dt.timezone.utc),runner)
