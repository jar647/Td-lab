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
import urllib.parse
import uuid
from scripts.nba_crossbook_capture import normalize
from scripts.nba_crossbook_coverage_probe import SPORT, stamp
from scripts.v2_nba_prop_markets import CORE_PROP_MARKETS, SUPPORTED_PROP_MARKETS
from scripts.v2_market_contracts import aware
from scripts.v2_nba_private_receipts import ReceiptTransport
from scripts.propline_store import StoreUnavailable

TABLE = "prop_shop_v2_nba_expanded_captures"
EXPANDED = tuple(m for m in SUPPORTED_PROP_MARKETS if m not in CORE_PROP_MARKETS)
MAX_BYTES = 800000
MAX_ROWS = 2500
META = ("capture_id","captured_at","stored_at","pair_count","object_digest")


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
    rows,rejected=normalize(deepcopy(board),captured_at,capture_id,prop_markets=EXPANDED)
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
         "pair_count":len(eligible),"payload":raw.decode("utf-8"),"object_digest":hashlib.sha256(raw).hexdigest()}
    return row


class ExpandedCaptureSession:
    """One authorized write attempt; no retry, readback or background fetch."""
    def __init__(self,transport: ReceiptTransport,authorize,clock=lambda:datetime.now(timezone.utc)):
        if not callable(authorize) or not callable(clock):
            raise ValueError("Recovery authorization required")
        self.transport=transport
        self.authorize=authorize
        self.clock=clock
        self.closed=False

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
                proof.get("authorized") is not True or type(proof.get("proof_run_id")) is not int or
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
                ack["object_digest"]!=row["object_digest"] or not aware(now) or not stored or
                not captured_at<=stored<=now or stored-captured_at>timedelta(minutes=5) or stored>=first_tip):
            raise StoreUnavailable("Expanded capture acknowledgement mismatch")
        return {**base,"capture_status":"PRIVATE_EXPANDED_CAPTURE_VERIFIED","stored_pairs":row["pair_count"],"db_requests":1}
