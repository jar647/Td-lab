"""Bounded private quote coverage for the immutable NBA pilot cohort.
No data writes, sportsbook API requests, odds output, or settlement claims.
"""
import datetime as dt
import json
import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlencode
from scripts.propline_store import PrivateStore
from scripts.v2_nba_ats_audit import COLUMNS, TABLE, safe_failure

IDS=("401910231","401910232","401910233","401910234")
MAX_ENTRIES=20
NODE="""
const fs=require('node:fs');
const {coverage}=require('./game_nba_cohort_market_coverage');
try{const x=JSON.parse(fs.readFileSync(0,'utf8'));
 process.stdout.write(JSON.stringify(coverage(x.original,x.recovery,x.entries,x.asOf)));
}catch{process.exitCode=1;}
"""
FIELDS=("spread_entries","duplicate_or_ambiguous","missing_forecast","forecast_mismatch",
        "invalid_pair_or_timing","missing_distribution","awaiting_grade","invalid_grade","eligible")
def evaluate(original,recovery,entries,now,runner=subprocess.run):
    result=runner(["node","-e",NODE],input=json.dumps({"original":original,"recovery":recovery,"entries":entries,"asOf":now.isoformat()},allow_nan=False),
                  text=True,capture_output=True,timeout=45,check=False,env={"PATH":os.environ.get("PATH","")})
    if result.returncode or len(result.stdout)>20000:
        raise ValueError("Private audit evaluation failed")
    out=json.loads(result.stdout)
    c=out.get("coverage",{})
    if out.get("schema")!="nba-frozen-cohort-market-coverage-v1" or set(c)!=set(FIELDS) or any(type(c[k]) is not int or not 0<=c[k]<=MAX_ENTRIES for k in FIELDS):
        raise ValueError("Unexpected private audit counts")
    if c["spread_entries"]!=len(entries) or sum(c[k] for k in FIELDS if k!="spread_entries")!=len(entries):
        raise ValueError("Private audit coverage did not reconcile")
    exact=c["awaiting_grade"]+c["eligible"]
    if not 0<=exact<=len(IDS) or out.get("frozen_games")!=len(IDS) or out.get("exact_pregame_pairs")!=exact or out.get("missing_exact_pairs")!=len(IDS)-exact or out.get("settlement_verified") is not False or out.get("promotion") is not False:
        raise ValueError("Private audit coverage did not reconcile")
    # Explicit allowlist: never forward a Node response verbatim.
    return {"status":"EXACT_PAIRS_AWAITING_VERIFIED_SETTLEMENT" if exact==len(IDS) else "MISSING_EXACT_MARKET_EVIDENCE",
            "frozen_games":len(IDS),"exact_pregame_pairs":exact,"missing_exact_pairs":len(IDS)-exact,
            "coverage":{k:c[k] for k in FIELDS},"settlement_verified":False,"provider_requests":0,"promotion":False}

def run(store,original,recovery,now,runner=subprocess.run):
    if now.utcoffset() is None:
        raise ValueError("Invalid audit input")
    # Authenticate the receipts before a private read. This also ensures the
    # known four-game scope cannot be replaced by untrusted IDs.
    evaluate(original,recovery,[],now,runner)
    query=urlencode({"select":COLUMNS,"sport":"eq.NBA","market":"eq.spreads",
                     "cohort":"eq.scheduled_primary","game_id":"in.("+",".join(IDS)+")",
                     "recorded_at":"lte."+now.isoformat(),"order":"entry_key.asc","limit":MAX_ENTRIES+1})
    rows=store._request(TABLE+"?"+query)
    if not isinstance(rows,list) or len(rows)>MAX_ENTRIES:
        return {"status":"PRIVATE_AUDIT_LIMIT_OR_UNAVAILABLE","provider_requests":0,"db_reads":1,"promotion":False}
    return {**evaluate(original,recovery,rows,now,runner),"db_reads":1}

def main():
    try:
        original=json.loads(Path(sys.argv[1]).read_text())
        recovery=json.loads(Path(sys.argv[2]).read_text())
        now=dt.datetime.now(dt.timezone.utc)
        if len(sys.argv)==4 and sys.argv[3]=="--receipt-only":
            # Validate actual receipts with no private-store read. Do not
            # represent the synthetic empty input as live market coverage.
            evaluate(original,recovery,[],now)
            out={"status":"RECEIPTS_VERIFIED_PRIVATE_READ_NOT_RUN","frozen_games":len(IDS),"provider_requests":0,"db_reads":0,"promotion":False}
        elif len(sys.argv)==3:
            store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
            out=run(store,original,recovery,now)
        else:
            raise ValueError("Invalid audit input")
        print("NBA_COHORT_PRIVATE_ATS_AUDIT",json.dumps(out,separators=(",",":")))
    except Exception as exc:
        print("NBA_COHORT_PRIVATE_ATS_AUDIT",json.dumps({"status":safe_failure(exc),"provider_requests":0,"promotion":False},separators=(",",":")))
        raise SystemExit(1) from None
if __name__=="__main__":
    main()
