"""Offline publication/recovery tests with bounded fake transport and real Node hash."""
import base64
from copy import deepcopy
from datetime import datetime, timezone, timedelta
import json
import struct
import subprocess
import unittest
import urllib.error
import urllib.parse
import zlib
from scripts.v2_nba_private_receipts import (ReceiptSession, ReceiptTransport, prepare, publication,
    compact,sha,MAX_METADATA,MAX_READ,MAX_PAYLOAD,StoreUnavailable,unpack,market_vector)
from scripts.propline_store import PROJECT_URL

NOW=datetime(2027,1,1,16,tzinfo=timezone.utc)
def iso(t): return t.isoformat(timespec="milliseconds")
def packed(v):
    c=zlib.compressobj(wbits=-15);return base64.b64encode(c.compress(struct.pack("<H",v)*100000)+c.flush()).decode()
def receipt():
    start=NOW-timedelta(seconds=90);end=NOW-timedelta(seconds=1);tip=NOW+timedelta(hours=3)
    d={"schema":"nba-aligned-prop-evidence-v2","status":"RESEARCH_ONLY","promotion":False,"draws":100000,
       "fixture":{"game_id":"999","home_team":"Home","away_team":"Away","starts_at":iso(tip)},
       "provider_event_id":None,"outcome_set":"synthetic run","model":"synthetic model","started_at":iso(start),
       "completed_at":iso(end),"input_times":{k:iso(start) for k in ("games","injuries","rosters")},
       "home":packed(110),"away":packed(100),"players":[{"provider_player_id":"nba:100","model_player_id":"123",
         "team":"Home","name_key":"álpha player","verified_at":iso(start),"valid_until":iso(tip),"source":"test source",
         "participation":packed(1),"markets":{"points":{"sides":["over"],"values":packed(20)}}}]}
    return {**d,"digest":sha(compact(d))}
def metadata(r):
    row,obj=prepare(r)
    return {**{k:row[k] for k in ("receipt_digest","game_id","tipoff","completed_at")},
            "object_digest":obj,"published_at":iso(NOW),"payload_bytes":len(row["payload"].encode()),"capture_slot":1}
def proof():
    return {"status":"RECENT_REST_PROBE_VERIFIED","authorized":True,"proof_run_id":123,"db_requests":0,"promotion":False,
            "proof_completed_at":iso(NOW-timedelta(minutes=1)),"proof_head_sha":"a"*40}
class Fake:
    def __init__(self,results):self.results=list(results);self.calls=[]
    def bounded_request(self,path,data=None,*,limit):
        self.calls.append((path,data,limit));x=self.results.pop(0)
        if isinstance(x,Exception):raise x
        return deepcopy(x)
class Receipts(unittest.TestCase):
    def setUp(self):self.r=receipt();self.meta=metadata(self.r)
    def session(self,results,authorize=proof,clock=lambda:NOW+timedelta(seconds=3)):
        self.transport=Fake(results);return ReceiptSession(self.transport,authorize,clock)
    def test_publish_metadata_only_no_download_and_cache(self):
        s=self.session([[self.meta]])
        e=s.publish(self.r)
        self.assertEqual(e["publication"]["object_digest"],self.meta["object_digest"])
        self.assertEqual((s.writes,s.reads),(1,0));self.assertEqual(len(self.transport.calls),1)
        path,body,limit=self.transport.calls[0];self.assertEqual(limit,MAX_METADATA)
        self.assertNotIn("payload",urllib.parse.parse_qs(urllib.parse.urlsplit(path).query)["select"][0].split(","))
        self.assertNotIn("published_at",body[0]);self.assertEqual(body[0]["payload"],compact(self.r).decode())
        e["receipt"]["model"]="altered"
        self.assertEqual(s.recover("999",self.r["digest"])["receipt"],self.r);self.assertEqual(len(self.transport.calls),1)
    def test_recover_exact_digest_one_request_and_no_repeat(self):
        row={**self.meta,"payload":compact(self.r).decode()}
        s=self.session([[row]])
        self.assertEqual(s.recover("999",self.r["digest"])["receipt"],self.r)
        path,data,limit=self.transport.calls[0];params=urllib.parse.parse_qs(urllib.parse.urlsplit(path).query)
        self.assertEqual(params["receipt_digest"],["eq."+self.r["digest"]]);self.assertEqual(params["game_id"],["eq.999"])
        self.assertEqual(params["limit"],["1"]);self.assertEqual(limit,MAX_READ)
        self.assertIsNone(data);s.recover("999",self.r["digest"]);self.assertEqual(len(self.transport.calls),1)
        with self.assertRaises(StoreUnavailable):s.recover("999","f"*64)
        self.assertEqual(len(self.transport.calls),1)
    def test_recovery_gate_and_402_latch(self):
        s=self.session([],authorize=lambda:{"authorized":False})
        with self.assertRaises(StoreUnavailable):s.publish(self.r)
        self.assertEqual(self.transport.calls,[])
        s=self.session([StoreUnavailable("Private receipt HTTP 402")])
        with self.assertRaises(StoreUnavailable):s.publish(self.r)
        with self.assertRaises(StoreUnavailable):s.recover("999",self.r["digest"])
        self.assertEqual(len(self.transport.calls),1)
    def test_duplicate_or_bad_ack_latches_no_followup(self):
        for result in ([],None,[{**self.meta,"object_digest":"a"*64}],[{**self.meta,"published_at":iso(NOW+timedelta(seconds=5))}],
                       [{**self.meta,"payload_bytes":1}],[{**self.meta,"capture_slot":0}]):
            s=self.session([result])
            with self.assertRaises((StoreUnavailable,ValueError)):s.publish(self.r)
            with self.assertRaises(StoreUnavailable):s.recover("999",self.r["digest"])
            self.assertEqual(len(self.transport.calls),1)
    def test_old_or_future_receipt_and_unknown_fields_never_write(self):
        for clock in (lambda:NOW+timedelta(minutes=5),lambda:NOW-timedelta(seconds=2)):
            s=self.session([],clock=clock)
            with self.assertRaises(ValueError):s.publish(self.r)
            self.assertEqual(self.transport.calls,[])
        for mutate in (lambda r:r.update(prices=[200]),lambda r:r["players"][0].update(odds=200),
                       lambda r:r["players"][0].update(participation=packed(2)),
                       lambda r:r.update(home=packed(100)),lambda r:r.update(home="A"*400004)):
            r=deepcopy(self.r);mutate(r);r["digest"]=sha(compact({k:v for k,v in r.items() if k!="digest"}))
            s=self.session([])
            with self.assertRaises(ValueError):s.publish(r)
            self.assertEqual(self.transport.calls,[])
    def test_recovery_tampered_payload_held(self):
        row={**self.meta,"payload":compact({**self.r,"model":"other"}).decode()}
        s=self.session([[row]])
        with self.assertRaises(ValueError):s.recover("999",self.r["digest"])
        self.assertEqual(len(self.transport.calls),1)
    def test_real_node_bridge_accepts_server_digest_and_unicode(self):
        e=publication(self.r,self.meta,NOW+timedelta(seconds=3))
        seen=iso(NOW+timedelta(seconds=2));payload={"evidence":[e],"capturedAt":iso(NOW+timedelta(seconds=3)),
         "asOf":iso(NOW+timedelta(seconds=4)),"tickets":[{"provider_event_id":"777","home":"Home","away":"Away",
         "starts_at":self.r["fixture"]["starts_at"],"fixture_ambiguous":False,"legs":[
         {"event":"777","market":"player_points","participant":"nba:100","name_key":"álpha player","side":"over","line":15,
         "observed":seen,"last_observed":seen},{"event":"777","market":"h2h","participant":"Home","side":"Home",
         "line":None,"observed":seen,"last_observed":seen}]}]}
        p=subprocess.run(["node","game_nba_aligned_prop_evidence.js"],input=json.dumps(payload),text=True,capture_output=True,check=True)
        result=json.loads(p.stdout)[0];self.assertEqual(result["status"],"ALIGNED_RESEARCH_VERIFIED")
        self.assertEqual(result["joint"]["all_win_count"],100000)
    def test_cross_language_bitpacked_vectors_are_exact_and_bounded(self):
        # Synthetic vectors for codec parity only. Each vector contains a
        # deterministic nonconstant sequence plus the maximum representable value.
        script="""const {pack}=require('./game_nba_aligned_prop_evidence');const crypto=require('node:crypto');
const output=[];for(const w of [1,2,3,5,7,8,9,12,15,16]){
let x=6472026;const mask=2**w-1;let a=Array.from({length:100000},()=>{x^=x<<13;x^=x>>>17;x^=x<<5;return (x>>>0)&mask;});
a[0]=0;a[1]=mask;const b=Buffer.alloc(200000);a.forEach((v,i)=>b.writeUInt16LE(v,i*2));
output.push({width:w,encoded:pack(a),digest:crypto.createHash('sha256').update(b).digest('hex')});}process.stdout.write(JSON.stringify(output));"""
        p=subprocess.run(["node","-e",script],capture_output=True,text=True,check=True)
        rows=json.loads(p.stdout);self.assertTrue(any(r["encoded"].startswith("b1:") for r in rows))
        for r in rows:
            v=unpack(r["encoded"]);self.assertEqual(len(v),100000);self.assertEqual(v[1],2**r["width"]-1)
            self.assertEqual(sha(struct.pack("<100000H",*v)),r["digest"])
        for bad in ("b1:0:AAA=","b1:16:AAA=","b1:3:AAA=",packed(1)+"A", "sum1"):
            with self.assertRaises(ValueError):unpack(bad)
        raw=base64.b64decode(packed(1))+b"x"
        with self.assertRaises(ValueError):unpack(base64.b64encode(raw).decode())
    def test_derived_receipt_publication_and_invalid_aliases(self):
        r=receipt();m=r["players"][0]["markets"]
        m["rebounds"]={"sides":["under"],"values":packed(6)};m["assists"]={"sides":["over"],"values":packed(4)}
        m["PRA"]={"sides":["over"],"values":"sum1"}
        r["digest"]=sha(compact({k:v for k,v in r.items() if k!="digest"}));prepare(r)
        self.assertEqual(market_vector(m,"PRA",{})[0],30)
        meta=metadata(r);self.assertEqual(publication(r,meta,NOW+timedelta(seconds=1))["receipt"],r)
        for mutate in (lambda m:m.pop("rebounds"),lambda m:m["points"].update(values="sum1"),
                       lambda m:m["points"].update(values=packed(65535))):
            bad=deepcopy(r);mutate(bad["players"][0]["markets"]);bad["digest"]=sha(compact({k:v for k,v in bad.items() if k!="digest"}))
            with self.assertRaises(ValueError):prepare(bad)
    def test_transport_bounds_and_402(self):
        class Response:
            def __enter__(self):return self
            def __exit__(self,*a):pass
            def read(self,n):self.n=n;return b"x"*n
        r=Response()
        t=ReceiptTransport(PROJECT_URL,"test-key",opener=lambda *a,**kw:r)
        with self.assertRaises(StoreUnavailable):t.bounded_request("test",limit=MAX_METADATA)
        self.assertEqual(r.n,MAX_METADATA+1)
        def fail(req,timeout):raise urllib.error.HTTPError(req.full_url,402,"test",None,None)
        t=ReceiptTransport(PROJECT_URL,"test-key",opener=fail)
        with self.assertRaisesRegex(StoreUnavailable,"402"):t.bounded_request("test",limit=MAX_METADATA)

    def test_expired_proof_blocks_both_reads_and_writes(self):
        for changed in ({"proof_completed_at":None},{"proof_completed_at":iso(NOW-timedelta(minutes=16))},
                        {"proof_completed_at":iso(NOW+timedelta(seconds=10))},{"proof_head_sha":None}):
            for action in ("read","write"):
                s=self.session([],authorize=lambda:{**proof(),**changed})
                with self.assertRaises(StoreUnavailable):
                    if action=="read":s.recover("999",self.r["digest"])
                    else:s.publish(self.r)
                self.assertEqual(self.transport.calls,[])

