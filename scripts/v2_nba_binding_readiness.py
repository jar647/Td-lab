"""Read-only REST readiness probe. No sportsbook data requests, no writes."""
import datetime as dt
import json
import os
import re
import sys
from scripts.propline_provider import stamp
from scripts.propline_store import PrivateStore
from scripts.v2_nba_ats_audit import safe_failure
from scripts.v2_nba_binding_persistence import TABLE

SPORT="basketball_nba"
def probe(store,check_table=False,clock=lambda:dt.datetime.now(dt.timezone.utc)):
    # Single metadata read: do not fetch a board or log any quote details.
    rows=store._request("prop_shop_odds_board_manifest?select=sport,fetched_at,quote_count&sport=eq."+SPORT)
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
        result=store._request(TABLE+"?select=forecast_id&limit=1")
        reads+=1
        if not isinstance(result,list) or len(result)>1 or any(not isinstance(r,dict) or set(r)!={"forecast_id"} or not re.fullmatch(r"[a-f0-9]{64}",str(r["forecast_id"])) for r in result):
            raise ValueError("Invalid research table response")
    return {"status":"REST_AVAILABLE_FRESH_BOARD" if board_fresh else "REST_AVAILABLE_BOARD_MISSING_OR_STALE",
            "rest_verified":True,"research_table_read_verified":bool(check_table),
            "board_fresh":board_fresh,"db_reads":reads,"db_writes":0,"provider_requests":0,"promotion":False}
def main():
    try:
        if len(sys.argv)>2 or len(sys.argv)==2 and sys.argv[1]!="--research-table":
            raise ValueError("Invalid audit input")
        store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
        out=probe(store,check_table=len(sys.argv)==2)
        print("NBA_BINDING_REST_READINESS",json.dumps(out,separators=(",",":")))
    except Exception as exc:
        print("NBA_BINDING_REST_READINESS",json.dumps({"status":safe_failure(exc),"rest_verified":False,"provider_requests":0,"promotion":False},separators=(",",":")))
        raise SystemExit(1) from None
if __name__=="__main__":
    main()
