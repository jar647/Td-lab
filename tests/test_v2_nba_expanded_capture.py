import unittest
from copy import deepcopy
from datetime import datetime,timedelta,timezone
import hashlib
import json
from scripts.v2_nba_expanded_capture import EXPANDED,prepare,ExpandedCaptureSession,TABLE
from scripts.propline_store import StoreUnavailable

NOW=datetime(2027,1,1,15,tzinfo=timezone.utc)
CAP=NOW-timedelta(seconds=10)
ID="00000000-0000-4000-8000-000000000001"
PROOF={"status":"RECENT_REST_PROBE_VERIFIED","authorized":True,"proof_run_id":1,
       "db_requests":0,"promotion":False}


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
        for mutate in (lambda r:[],lambda r:[{**r[0],"pair_count":1}],lambda r:[{**r[0],"object_digest":"0"*64}],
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
