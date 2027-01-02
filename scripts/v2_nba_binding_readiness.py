"""Read-only REST readiness probe. No sportsbook data requests, no writes."""
import datetime as dt
import json
import os
import re
import sys
import urllib.request
import uuid
from scripts.v2_nba_private_receipts import ReceiptTransport
from scripts.v2_nba_release_readiness import PATHS
from scripts.propline_provider import stamp
from scripts.propline_store import PrivateStore
from scripts.v2_nba_ats_audit import safe_failure
from scripts.v2_nba_binding_persistence import TABLE

SPORT="basketball_nba"
MANIFEST="prop_shop_odds_board_manifest?select=sport,fetched_at,quote_count&sport=eq."+SPORT
IDENTIFIER=TABLE+"?select=forecast_id&limit=1"
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None
class ReadOnlyProbeStore(PrivateStore):
    """No secret-bearing redirect or write path in readiness-only transport."""
    def __init__(self, url, key, opener=None):
        super().__init__(url,key,opener or urllib.request.build_opener(NoRedirect()).open)
    def _request(self,path,data=None,**kwargs):
        if path not in (MANIFEST,IDENTIFIER) or data is not None or kwargs:
            raise ValueError("Invalid readiness request")
        return super()._request(path)
def probe(store,check_table=False,clock=lambda:dt.datetime.now(dt.timezone.utc)):
    # Single metadata read: do not fetch a board or log any quote details.
    rows=store._request(MANIFEST)
    if not isinstance(rows,list) or len(rows)>1:
        raise ValueError("Invalid readiness manifest")
    board_fresh=False
    if rows:
        row=rows[0]
        t=stamp(row.get("fetched_at"))
        n=row.get("quote_count")
        now=clock()
        if row.get("sport")!=SPORT or not t or t>now or type(n) is not int or n<1:
            raise ValueError("Invalid readiness manifest")
        board_fresh=now-t<=dt.timedelta(minutes=5)
    reads=1
    if check_table:
        result=store._request(IDENTIFIER)
        reads+=1
        if not isinstance(result,list) or len(result)>1 or any(not isinstance(r,dict) or set(r)!={"forecast_id"} or not re.fullmatch(r"[a-f0-9]{64}",str(r["forecast_id"])) for r in result):
            raise ValueError("Invalid research table response")
    return {"status":"REST_AVAILABLE_FRESH_BOARD" if board_fresh else "REST_AVAILABLE_BOARD_MISSING_OR_STALE",
            "rest_verified":True,"research_table_read_verified":bool(check_table),
            "board_fresh":board_fresh,"db_reads":reads,"db_writes":0,"provider_requests":0,"promotion":False}
class DashboardProbeStore(ReceiptTransport):
    """Byte-bounded, fixed-path GET only; no raw feed or credentials in logs."""
    def bounded_request(self,path,data=None,*,limit):
        if path not in (MANIFEST,*(p for p,_ in PATHS)) or data is not None or limit!=2048:
            raise ValueError("Invalid dashboard readiness request")
        return super().bounded_request(path,limit=limit)
    def _request(self,path):
        return self.bounded_request(path,limit=2048)

def dashboard_probe(store,clock=lambda:dt.datetime.now(dt.timezone.utc)):
    """One manifest and two identifier reads, stopping on any error.

    Only the explicitly authorized dashboard request may run this after
    authenticated management catalog checks. Never read payloads or odds.
    """
    out=probe(store,clock=clock)
    # Access and board freshness are independent. A valid but stale manifest
    # is still evidence of REST availability, not permission to research it.
    # The pilot separately requires fresh board/quota and exact quote times.
    for path,key in PATHS:
        rows=store._request(path)
        if not isinstance(rows,list) or len(rows)>1:
            raise ValueError("Malformed identifier response")
        for r in rows:
            if not isinstance(r,dict) or set(r)!={key} or not isinstance(r[key],str):
                raise ValueError("Malformed identifier response")
            if key=="capture_id" and str(uuid.UUID(r[key]))!=r[key]:
                raise ValueError("Invalid capture ID")
            if key=="receipt_digest" and not re.fullmatch(r"[a-f0-9]{64}",r[key]):
                raise ValueError("Invalid receipt digest")
        out["db_reads"]+=1
    return {**out,"status":"PRIVATE_DASHBOARD_TABLE_REST_VERIFIED",
            "expanded_rest_verified":True,"aligned_rest_verified":True}

def main():
    try:
        if len(sys.argv)>2 or len(sys.argv)==2 and sys.argv[1] not in ("--research-table","--dashboard-tables"):
            raise ValueError("Invalid audit input")
        args=(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
        if len(sys.argv)==2 and sys.argv[1]=="--dashboard-tables":
            out=dashboard_probe(DashboardProbeStore(*args))
        else:
            out=probe(ReadOnlyProbeStore(*args),check_table=len(sys.argv)==2)
        print("NBA_BINDING_REST_READINESS",json.dumps(out,separators=(",",":")))
    except Exception as exc:
        print("NBA_BINDING_REST_READINESS",json.dumps({"status":safe_failure(exc),"rest_verified":False,"provider_requests":0,"promotion":False},separators=(",",":")))
        raise SystemExit(1) from None
if __name__=="__main__":
    main()
