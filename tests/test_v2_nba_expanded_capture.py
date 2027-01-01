import unittest
from copy import deepcopy
from datetime import datetime,timedelta,timezone
import hashlib
import json
from scripts.v2_nba_expanded_capture import EXPANDED,prepare,ExpandedCaptureSession,TABLE,restore_pairs,bind_archive,expanded_authorization
from scripts.propline_store import StoreUnavailable

NOW=datetime(2027,1,1,15,tzinfo=timezone.utc)
CAP=NOW-timedelta(seconds=10)
ID="00000000-0000-4000-8000-000000000001"
PROOF={"status":"RECENT_REST_PROBE_VERIFIED","authorized":True,"proof_run_id":1,
       "db_requests":0,"promotion":False,"expanded_schema_verified":True,
       "proof_completed_at":(NOW-timedelta(minutes=1)).isoformat(),"proof_head_sha":"a"*40}


class Transport:
    def __init__(self,mutate=None):self.calls=[];self.mutate=mutate
    def bounded_request(self,path,data,*,limit):
        self.calls.append((path,limit))
        row=data[0]
        result=[{k:v for k,v in row.items() if k!="payload"}]
        result[0]["stored_at"]=NOW.isoformat()
        return self.mutate(result) if self.mutate else result


class ExpandedCaptureTests(unittest.TestCase):
    def setUp(self):
        seen=(CAP-timedelta(seconds=10)).isoformat()
        def market(m):
            return {"key":m,"last_update":seen,"line_type":"main","outcomes":[
                {"name":s,"point":5.5,"price":-110,"player_id":"nba:100",
                 "last_seen_at":seen} for s in ("Over","Under")]}
        self.board=[{"sport_key":"basketball_nba","id":"100","commence_time":(NOW+timedelta(hours=2)).isoformat(),
                     "bookmakers":[{"key":book,"markets":[market(m) for m in (*EXPANDED,"player_points")]} for book in ("hardrock","draftkings","fanduel","betmgm")]}]
    def session(self,t,proof=PROOF):return ExpandedCaptureSession(t,lambda:proof,clock=lambda:NOW)
    def test_prepare_only_eight_expanded_main_markets(self):
        row=prepare(self.board,CAP,ID,NOW);pairs=json.loads(row["payload"])
        self.assertEqual(row["pair_count"],32)
        self.assertEqual({p["market"] for p in pairs},set(EXPANDED))
        self.assertEqual(row["object_digest"],hashlib.sha256(row["payload"].encode()).hexdigest())
        self.assertEqual(len(row["source_digest"]),64)
        self.assertTrue(all("capture_id" not in p and "captured_at" not in p for p in pairs))
    def test_invalid_or_stale_board_held_before_write(self):
        for change in (lambda b:b.append(deepcopy(b[0])),lambda b:b[0].update(sport_key="football_nfl")):
            b=deepcopy(self.board);change(b);t=Transport()
            with self.assertRaises(ValueError):self.session(t).publish(b,CAP,ID)
            self.assertEqual(t.calls,[])
        with self.assertRaises(ValueError):prepare(self.board,NOW-timedelta(minutes=6),ID,NOW)
        for b in self.board[0]["bookmakers"]:
            for m in b["markets"]:m["line_type"]="alternate"
        t=Transport();r=self.session(t).publish(self.board,CAP,ID)
        self.assertEqual(r["capture_status"],"NO_FRESH_EXPANDED_PAIRS")
        self.assertEqual(t.calls,[])
    def test_permission_gate_and_one_atomic_metadata_response(self):
        t=Transport();s=self.session(t,{"authorized":True})
        with self.assertRaises(StoreUnavailable):s.publish(self.board,CAP,ID)
        self.assertEqual(t.calls,[])
        s=self.session(t);r=s.publish(self.board,CAP,ID)
        self.assertEqual(r["capture_status"],"PRIVATE_EXPANDED_CAPTURE_VERIFIED")
        self.assertEqual(r["stored_pairs"],32);self.assertEqual(r["db_requests"],1)
        self.assertEqual(r["provider_requests"],0);self.assertFalse(r["promotion"]);self.assertEqual(r["plays"],[])
        self.assertEqual(len(t.calls),1);self.assertTrue(t.calls[0][0].startswith(TABLE+"?"))
        self.assertNotIn("payload",t.calls[0][0])
        with self.assertRaises(StoreUnavailable):s.publish(self.board,CAP,ID)
        self.assertEqual(len(t.calls),1)
    def test_ambiguous_or_tampered_ack_never_retries(self):
        for mutate in (lambda r:[],lambda r:[{**r[0],"pair_count":1}],lambda r:[{**r[0],"object_digest":"0"*64}],lambda r:[{**r[0],"source_digest":"0"*64}],
                       lambda r:[{**r[0],"stored_at":(NOW+timedelta(seconds=1)).isoformat()}],
                       lambda r:[{**r[0],"payload":"unexpected"}]):
            t=Transport(mutate);s=self.session(t)
            with self.assertRaises(StoreUnavailable):s.publish(self.board,CAP,ID)
            with self.assertRaises(StoreUnavailable):s.publish(self.board,CAP,ID)
            self.assertEqual(len(t.calls),1)
    def test_pairs_require_exact_side_timestamp_and_id(self):
        b=self.board[0]["bookmakers"][0];m=b["markets"][0]
        m["outcomes"][1]["point"]=6.5
        b["markets"][1]["outcomes"][1].pop("player_id")
        b["markets"][2]["outcomes"][0]["last_seen_at"]=(CAP-timedelta(minutes=8)).isoformat()
        self.assertEqual(prepare(self.board,CAP,ID,NOW)["pair_count"],29)

    def test_exact_source_and_archive_match(self):
        t=Transport();s=self.session(t)
        s.publish(self.board,CAP,ID)
        archive=s.verified_receipt()
        self.assertEqual(len(restore_pairs(archive,NOW)),32)
        self.assertEqual(len(bind_archive(self.board,CAP,ID,archive,NOW)),32)
        changed=deepcopy(self.board)
        changed[0]["bookmakers"][0]["markets"][0]["outcomes"][0]["description"]="Different Name"
        with self.assertRaises(ValueError):bind_archive(changed,CAP,ID,archive,NOW)
        changed=deepcopy(self.board);changed[0]["home_team"]="Other Team"
        with self.assertRaises(ValueError):bind_archive(changed,CAP,ID,archive,NOW)
        for mutate in (lambda a:a.update(object_digest="0"*64),
                       lambda a:a.update(stored_at=(NOW+timedelta(seconds=1)).isoformat()),
                       lambda a:a.update(pair_count=31),
                       lambda a:a.update(payload=a["payload"]+" ")):
            a=deepcopy(archive);mutate(a)
            with self.assertRaises(ValueError):restore_pairs(a,NOW)
        a=deepcopy(archive);a["payload"]="[]"
        a["object_digest"]=hashlib.sha256(a["payload"].encode()).hexdigest()
        with self.assertRaises(ValueError):restore_pairs(a,NOW)
        archive["payload"]="changed"
        self.assertEqual(len(restore_pairs(s.verified_receipt(),NOW)),32)

    def test_schema_preflight_required_and_no_receipt_on_failure(self):
        transport=Transport();proof={**PROOF,"expanded_schema_verified":False};s=self.session(transport,proof)
        with self.assertRaises(StoreUnavailable):s.publish(self.board,CAP,ID)
        with self.assertRaises(StoreUnavailable):s.verified_receipt()
        self.assertEqual(transport.calls,[])

    def test_compose_schema_and_rest_proofs(self):
        schema={"status":"EXPANDED_SCHEMA_VERIFIED","table_present":True,"validator_present":True,
                "permissions_verified":True,"promotion":False}
        proof={k:v for k,v in PROOF.items() if k!="expanded_schema_verified"}
        self.assertEqual(expanded_authorization(proof,schema),PROOF)
        for key,value in (("permissions_verified",False),("table_present",1),("status","EXPANDED_SCHEMA_HELD"),("promotion",True)):
            with self.assertRaises(StoreUnavailable):expanded_authorization(proof,{**schema,key:value})

    def test_expired_recovery_proof_never_writes(self):
        for changed in ({"proof_completed_at":None},{"proof_completed_at":(NOW-timedelta(minutes=16)).isoformat()},
                        {"proof_completed_at":(NOW+timedelta(seconds=1)).isoformat()},{"proof_head_sha":None}):
            t=Transport();s=self.session(t,{**PROOF,**changed})
            with self.assertRaises(StoreUnavailable):s.publish(self.board,CAP,ID)
            self.assertEqual(t.calls,[])
