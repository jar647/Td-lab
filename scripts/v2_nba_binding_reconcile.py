"""One bounded, private read for verified frozen receipt IDs. Aggregate-only.
A verified stored pair is not proof of sportsbook settlement equivalence."""
import datetime as dt
import json
import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlencode
from scripts.propline_store import PrivateStore
from scripts.v2_nba_ats_audit import safe_failure
from scripts.v2_nba_binding_persistence import TABLE, STORED_FIELDS, hash_value, verify_stored
from scripts.v2_nba_board_binding import node

def run(store, receipt, now, runner=subprocess.run):
    proof=node({"receipt":receipt,"preflight":True,"asOf":now.isoformat()},runner)
    frozen=proof.get("frozen")
    if type(frozen) is not int or not 0<=frozen<=50 or frozen!=len(receipt["records"]):
        raise ValueError("Invalid audit input")
    ids={hash_value(r["key"]) for r in receipt["records"]}
    if len(ids)!=frozen:
        raise ValueError("Ambiguous frozen forecast")
    out={"frozen":frozen,"stored":0,"verified":0,"missing":frozen,"invalid":0,"db_reads":0,"db_writes":0,
         "provider_requests":0,"settlement_verified":False,"promotion":False}
    if not ids:
        return {"status":"NO_FROZEN_FORECASTS",**out}
    query=urlencode({"select":",".join(STORED_FIELDS),"forecast_id":"in.("+",".join(sorted(ids))+")","limit":frozen+1})
    rows=store._request(TABLE+"?"+query)
    if not isinstance(rows,list) or len(rows)>frozen:
        raise ValueError("Private audit coverage did not reconcile")
    seen=set()
    for row in rows:
        if not isinstance(row,dict) or not isinstance(row.get("forecast_id"),str) or row["forecast_id"] not in ids or row["forecast_id"] in seen:
            raise ValueError("Private audit coverage did not reconcile")
        seen.add(row["forecast_id"])
        try:
            verify_stored(receipt,row,now)
            out["verified"]+=1
        except (ValueError,TypeError,KeyError,OverflowError):
            out["invalid"]+=1
    out.update(stored=len(rows),missing=frozen-len(rows),db_reads=1)
    if out["invalid"]:
        status="STORED_BINDING_INVALID"
    elif out["missing"]:
        status="STORED_BINDING_COVERAGE_INCOMPLETE"
    else:
        status="STORED_BINDINGS_VERIFIED_SETTLEMENT_HELD"
    return {"status":status,**out}

def main():
    try:
        if len(sys.argv)!=2:
            raise ValueError("Invalid audit input")
        receipt=json.loads(Path(sys.argv[1]).read_text())
        store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
        out=run(store,receipt,dt.datetime.now(dt.timezone.utc))
        print("NBA_STORED_BINDING_RECONCILIATION",json.dumps(out,separators=(",",":")))
        if out["invalid"]:
            raise SystemExit(1)
    except Exception as exc:
        print("NBA_STORED_BINDING_RECONCILIATION",json.dumps({"status":safe_failure(exc),"provider_requests":0,"promotion":False},separators=(",",":")))
        raise SystemExit(1) from None
if __name__=="__main__":
    main()
