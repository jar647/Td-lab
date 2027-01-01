"""Manual private capture of expanded NBA main-pair evidence from a supplied raw board.

This never requests odds, changes the core writer, generates plays or grants
settlement equivalence. Do not invoke on production until the separate draft
schema and recent REST recovery gate have been verified. Caller authenticates
the raw provider snapshot and its capture time. A digest binds bytes, not source.
"""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import hashlib
import json
import re
import urllib.parse
import uuid
from scripts.nba_crossbook_capture import normalize
from scripts.nba_crossbook_coverage_probe import SPORT, stamp, BOOKS, good_price, good_point
from scripts.v2_nba_prop_markets import CORE_PROP_MARKETS, SUPPORTED_PROP_MARKETS
from scripts.v2_market_contracts import aware
from scripts.v2_nba_private_receipts import ReceiptTransport
from scripts.propline_store import StoreUnavailable

TABLE = "prop_shop_v2_nba_expanded_captures"
EXPANDED = tuple(m for m in SUPPORTED_PROP_MARKETS if m not in CORE_PROP_MARKETS)
MAX_BYTES = 800000
MAX_ROWS = 2500
MAX_SOURCE_BYTES = 16_000_000
PAIR_FIELDS = {"event_id","tipoff","book","market","player_id","line","over_price","under_price","over_seen_at","under_seen_at"}
META = ("capture_id","captured_at","stored_at","pair_count","object_digest","source_digest")


def compact(x):
    return json.dumps(x,ensure_ascii=False,allow_nan=False,separators=(",",":"),sort_keys=True).encode("utf-8")


def prepare(board,captured_at,capture_id,now):
    if (not aware(now) or not aware(captured_at) or
            not timedelta(0)<=now-captured_at<=timedelta(minutes=5)):
        raise ValueError("Expanded capture time invalid")
    if not isinstance(capture_id,str) or str(uuid.UUID(capture_id))!=capture_id:
        raise ValueError("Invalid capture ID")
    if not isinstance(board,list) or any(not isinstance(e,dict) or e.get("sport_key")!=SPORT for e in board):
        raise ValueError("Invalid NBA snapshot")
    ids=[str(e.get("id","")) for e in board]
    if any(not e.isascii() or not e.isdigit() for e in ids) or len(set(ids))!=len(ids):
        raise ValueError("Ambiguous NBA event")
    board=deepcopy(board)
    source=compact(board)
    if len(source)>MAX_SOURCE_BYTES:
        raise ValueError("Expanded source exceeds size bound")
    rows,_=normalize(board,captured_at,capture_id,prop_markets=EXPANDED)
    eligible=[]
    for r in rows:
        if (captured_at-min(stamp(r["over_seen_at"]),stamp(r["under_seen_at"]))>timedelta(minutes=5) or
                stamp(r["tipoff"])<=now or not 0<=r["line"]<1000 or r["line"]*2!=int(r["line"]*2)):
            continue
        eligible.append({k:v for k,v in r.items() if k not in ("capture_id","captured_at")})
    if not eligible:
        return None
    eligible.sort(key=lambda r:(r["event_id"],r["book"],r["market"],r["player_id"]))
    raw=compact(eligible)
    if len(raw)>MAX_BYTES or len(eligible)>MAX_ROWS:
        raise ValueError("Expanded capture exceeds storage bound")
    row={"capture_id":capture_id,"captured_at":captured_at.isoformat(),
         "pair_count":len(eligible),"payload":raw.decode("utf-8"),"object_digest":hashlib.sha256(raw).hexdigest(),
         "source_digest":hashlib.sha256(source).hexdigest()}
    return row


def restore_pairs(archive,now):
    """Validate a row obtained from the authenticated private archive.

    This is byte integrity and pregame chronology, not authentication of a
    caller-provided dict or proof of settlement equivalence.
    """
    def require(ok):
        if not ok:
            raise ValueError("Invalid expanded archive")
    require(isinstance(archive,dict) and set(archive)==set((*META,"payload")) and aware(now))
    rid=archive["capture_id"]
    require(isinstance(rid,str) and str(uuid.UUID(rid))==rid)
    capture,stored=stamp(archive["captured_at"]),stamp(archive["stored_at"])
    require(capture and stored and capture<=stored<=now and stored-capture<=timedelta(minutes=5))
    n=archive["pair_count"];raw=archive["payload"]
    require(type(n) is int and 1<=n<=MAX_ROWS and isinstance(raw,str) and 0<len(raw.encode("utf-8"))<=MAX_BYTES)
    require(all(isinstance(archive[k],str) and re.fullmatch(r"[0-9a-f]{64}",archive[k]) for k in ("source_digest","object_digest")))
    require(hashlib.sha256(raw.encode("utf-8")).hexdigest()==archive["object_digest"])
    pairs=json.loads(raw)
    require(isinstance(pairs,list) and len(pairs)==n and compact(pairs)==raw.encode("utf-8"))
    seen=set();tips={};out=[]
    for r in pairs:
        require(isinstance(r,dict) and set(r)==PAIR_FIELDS)
        e,p,m,b=r["event_id"],r["player_id"],r["market"],r["book"]
        require(isinstance(e,str) and re.fullmatch(r"[0-9]+",e) and
                isinstance(p,str) and re.fullmatch(r"nba:[0-9]+",p) and m in EXPANDED and b in BOOKS)
        tip,over,under=map(stamp,(r["tipoff"],r["over_seen_at"],r["under_seen_at"]))
        require(tip and over and under and capture+timedelta(minutes=2)<tip<=capture+timedelta(hours=24)
                and stored<tip and max(over,under)<=capture
                and capture-min(over,under)<=timedelta(minutes=5) and abs(over-under)<=timedelta(minutes=2))
        line=r["line"]
        require(good_point(line) and line<1000 and line*2==int(line*2) and good_price(r["over_price"]) and good_price(r["under_price"]))
        key=(e,b,m,p)
        require(key not in seen and (e not in tips or tips[e]==tip))
        seen.add(key);tips[e]=tip
        out.append({**r,"capture_id":rid,"captured_at":capture.isoformat()})
    return out


def bind_archive(board,captured_at,capture_id,archive,now):
    """Bind an authenticated stored receipt to the original raw source."""
    rows=restore_pairs(archive,now)
    expected=prepare(board,captured_at,capture_id,now)
    if (expected is None or stamp(archive["captured_at"])!=captured_at or
            any(archive[k]!=expected[k] for k in ("capture_id","pair_count","payload","object_digest","source_digest"))):
        raise ValueError("Expanded archive does not match snapshot")
    return rows


def expanded_authorization(rest_proof,schema_result):
    """Combine an already authenticated REST recovery proof and schema check.

    Caller must obtain both through the authorized deployment boundary;
    passing a fabricated dict is not independent authorization.
    """
    if (not isinstance(rest_proof,dict) or not isinstance(schema_result,dict) or
            set(schema_result)!={"status","table_present","validator_present","permissions_verified","promotion"} or
            schema_result["status"]!="EXPANDED_SCHEMA_VERIFIED" or
            any(schema_result[k] is not True for k in ("table_present","validator_present","permissions_verified")) or
            schema_result["promotion"] is not False):
        raise StoreUnavailable("Expanded schema preflight held")
    return {**rest_proof,"expanded_schema_verified":True}


class ExpandedCaptureSession:
    """One authorized write attempt; no retry, readback or background fetch."""
    def __init__(self,transport: ReceiptTransport,authorize,clock=lambda:datetime.now(timezone.utc)):
        if not callable(authorize) or not callable(clock):
            raise ValueError("Recovery authorization required")
        self.transport=transport
        self.authorize=authorize
        self.clock=clock
        self.closed=False
        self._verified_receipt=None

    def publish(self,board,captured_at,capture_id):
        if self.closed:
            raise StoreUnavailable("Expanded capture session closed")
        self.closed=True
        row=prepare(board,captured_at,capture_id,self.clock())
        base={"status":"RESEARCH_ONLY","provider_requests":0,"db_requests":0,"promotion":False,"plays":[]}
        if row is None:
            return {**base,"capture_status":"NO_FRESH_EXPANDED_PAIRS","stored_pairs":0}
        proof=self.authorize()
        if (not isinstance(proof,dict) or proof.get("status")!="RECENT_REST_PROBE_VERIFIED" or
                proof.get("authorized") is not True or proof.get("expanded_schema_verified") is not True or type(proof.get("proof_run_id")) is not int or
                proof["proof_run_id"]<1 or proof.get("db_requests")!=0 or proof.get("promotion") is not False):
            raise StoreUnavailable("Expanded capture recovery gate held")
        path=TABLE+"?"+urllib.parse.urlencode({"on_conflict":"capture_id","select":",".join(META)})
        # Shared restricted private transport uses return=representation and
        # ignore-duplicates. An empty or mismatched result is never success.
        result=self.transport.bounded_request(path,[row],limit=4096)
        if not isinstance(result,list) or len(result)!=1 or not isinstance(result[0],dict) or set(result[0])!=set(META):
            raise StoreUnavailable("Expanded capture acknowledgement unavailable")
        ack=result[0];stored=stamp(ack["stored_at"]);now=self.clock()
        first_tip=min(stamp(r["tipoff"]) for r in json.loads(row["payload"]))
        if (ack["capture_id"]!=capture_id or stamp(ack["captured_at"])!=captured_at or
                type(ack["pair_count"]) is not int or ack["pair_count"]!=row["pair_count"] or
                ack["object_digest"]!=row["object_digest"] or ack["source_digest"]!=row["source_digest"] or not aware(now) or not stored or
                not captured_at<=stored<=now or stored-captured_at>timedelta(minutes=5) or stored>=first_tip):
            raise StoreUnavailable("Expanded capture acknowledgement mismatch")
        receipt={**row,"stored_at":ack["stored_at"]}
        restore_pairs(receipt,now)
        self._verified_receipt=receipt
        return {**base,"capture_status":"PRIVATE_EXPANDED_CAPTURE_VERIFIED","stored_pairs":row["pair_count"],"db_requests":1}

    def verified_receipt(self):
        """Private in-memory handoff only; never include payload in a log."""
        if self._verified_receipt is None:
            raise StoreUnavailable("Expanded capture not verified")
        return deepcopy(self._verified_receipt)
