import datetime as dt
import json
import unittest
from copy import deepcopy
from types import SimpleNamespace
from test_v2_nba_binding_persistence import NOW,TIP,RECEIPT,ENTRY,iso
from scripts.v2_nba_binding_persistence import prepare,verify_stored,binding_digest
from scripts.v2_nba_binding_reconcile import run

class Store:
    def __init__(self,rows):self.rows=rows;self.calls=[]
    def _request(self,path):self.calls.append(path);return self.rows
def proof(*args,**kwargs):
    return SimpleNamespace(returncode=0,stdout='{"frozen":1,"pregame":0}')
def saved():
    return {**prepare(RECEIPT,[ENTRY],NOW)[0],"stored_at":iso(NOW+dt.timedelta(seconds=1))}
class ReconcileTest(unittest.TestCase):
    def test_after_tip_roundtrip(self):
        row=saved()
        for k in ("forecast_at","forecast_start","tipoff","observed_at","last_observed_at","board_fetched_at","recorded_at","stored_at"):
            row[k]=row[k].replace("+00:00","Z")
        row["model_value"]=3.0
        self.assertEqual(row["binding_digest"],binding_digest(row))
        self.assertTrue(verify_stored(RECEIPT,row,TIP+dt.timedelta(hours=3)))
        s=Store([row]);out=run(s,RECEIPT,TIP+dt.timedelta(hours=3),proof)
        self.assertEqual(out["status"],"STORED_BINDINGS_VERIFIED_SETTLEMENT_HELD");self.assertEqual(out["verified"],1)
        self.assertEqual(out["db_reads"],1);self.assertEqual(out["db_writes"],0);self.assertEqual(out["provider_requests"],0)
        self.assertFalse(out["settlement_verified"]);self.assertFalse(out["promotion"])
        self.assertNotIn(row["forecast_id"],json.dumps(out));self.assertNotIn("first_price",json.dumps(out))
        self.assertEqual(len(s.calls),1)
    def test_missing_and_wrong_scope(self):
        self.assertEqual(run(Store([]),RECEIPT,TIP,proof)["missing"],1)
        row=saved()
        for batch in ([row,row],[{**row,"forecast_id":"d"*64}]):
            with self.assertRaises(ValueError):run(Store(batch),RECEIPT,TIP,proof)
    def test_tampered_evidence_holds(self):
        row=saved()
        for key,value in (("first_price",-115),("receipt_digest","d"*64),("forecast_digest","d"*64),("engine_version","other"),("settlement_verified",True),("promotion",True),("book","other"),("binding_digest","d"*64)):
            altered={**row,key:value}
            out=run(Store([altered]),RECEIPT,TIP,proof)
            self.assertEqual(out["invalid"],1);self.assertEqual(out["verified"],0)
    def test_late_or_unauthorized_server_clock_even_if_digest_matches(self):
        row=saved()
        for updates in ({"stored_at":iso(TIP)},{"stored_at":iso(NOW+dt.timedelta(seconds=61))},{"stored_at":iso(NOW-dt.timedelta(seconds=6))},{"recorded_at":iso(TIP)},{"stored_at":iso(NOW+dt.timedelta(seconds=10)),"observed_at":iso(NOW-dt.timedelta(minutes=5))}):
            changed={**row,**updates};changed["binding_digest"]=binding_digest(changed)
            with self.assertRaises(ValueError):verify_stored(RECEIPT,changed,TIP+dt.timedelta(hours=2))
        with self.assertRaises(ValueError):verify_stored(RECEIPT,row,NOW)
    def test_unverified_receipt_never_reads(self):
        s=Store([])
        with self.assertRaises(ValueError):run(s,RECEIPT,TIP,lambda *a,**k:SimpleNamespace(returncode=1,stdout=""))
        self.assertEqual(s.calls,[])
    def test_same_evidence_with_offset_and_integer_encoding(self):
        row=saved();other=deepcopy(row)
        other["forecast_at"]=dt.datetime.fromisoformat(row["forecast_at"]).astimezone(dt.timezone(dt.timedelta(hours=-5))).isoformat()
        other["model_value"]=3.0
        self.assertEqual(binding_digest(row),binding_digest(other))
        other["model_value"]=3.1
        self.assertNotEqual(binding_digest(row),binding_digest(other))
