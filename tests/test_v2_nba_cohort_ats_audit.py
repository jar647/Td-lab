import datetime as dt
import json
from types import SimpleNamespace
import unittest
from scripts.v2_nba_cohort_ats_audit import run,evaluate,FIELDS,MAX_ENTRIES,IDS

NOW=dt.datetime.now(dt.timezone.utc)
class Store:
    def __init__(self,rows): self.rows=rows; self.calls=[]
    def _request(self,path): self.calls.append(path); return self.rows

def fake_runner(*args,**kwargs):
    entries=json.loads(kwargs["input"])["entries"]
    n=len(entries)
    counts={k:0 for k in FIELDS}
    counts.update(spread_entries=n,missing_forecast=n)
    return SimpleNamespace(returncode=0,stdout=json.dumps({"schema":"nba-frozen-cohort-market-coverage-v1",
        "frozen_games":4,"exact_pregame_pairs":0,"missing_exact_pairs":4,"coverage":counts,
        "settlement_verified":False,"promotion":False,"private_bonus":"never export me"}))

class CohortPrivateAuditTest(unittest.TestCase):
    def test_one_bounded_read_and_allowlist(self):
        store=Store([{"secret":"private quote"}])
        report=run(store,{}, {},NOW,fake_runner)
        self.assertEqual(report["db_reads"],1)
        self.assertEqual(report["missing_exact_pairs"],4)
        self.assertEqual(report["coverage"]["missing_forecast"],1)
        self.assertNotIn("private_bonus",report)
        self.assertNotIn("private quote",json.dumps(report))
        self.assertEqual(len(store.calls),1)
        for i in IDS: self.assertIn(i,store.calls[0])
        self.assertIn("cohort=eq.scheduled_primary",store.calls[0])
    def test_preflight_prevents_unverified_receipt_read(self):
        store=Store([])
        with self.assertRaisesRegex(ValueError,"Private audit evaluation failed"):
            run(store,{}, {},NOW,lambda *a,**k:SimpleNamespace(returncode=1,stdout="",stderr="private"))
        self.assertEqual(store.calls,[])
    def test_limit_fails_closed(self):
        r=run(Store([{}]*(MAX_ENTRIES+1)),{}, {},NOW,fake_runner)
        self.assertEqual(r["status"],"PRIVATE_AUDIT_LIMIT_OR_UNAVAILABLE")
    def test_inconsistent_counts_are_rejected(self):
        def bad(*a,**k):
            r=fake_runner(*a,**k); x=json.loads(r.stdout);x["exact_pregame_pairs"]=4;r.stdout=json.dumps(x);return r
        with self.assertRaisesRegex(ValueError,"coverage did not reconcile"):
            evaluate({}, {},[],NOW,bad)
