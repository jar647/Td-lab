"""Read-only diagnostic for the private NBA scheduled forward ledger.

Uses one bounded Supabase read, no odds provider calls, no DB writes and no
raw output or artifacts. Until actual settlement is verified, reports only
coverage and validation blocks; never a live recommendation.
"""
import datetime as dt
import json
import os
import re
from pathlib import Path
import subprocess
import sys
from urllib.parse import urlencode

from scripts.propline_store import PrivateStore, StoreUnavailable

TABLE = "prop_shop_game_forward_markets"
COLUMNS = ("entry_key,sport,cohort,game_id,forecast_ref,model_version,provider_event_id,"
           "market,forecast_at,forecast_start,tipoff,board_fetched_at,observed_at,"
           "last_observed_at,recorded_at,model_value,market_value,first_price,"
           "second_price,first_line,second_line")
MAX_ENTRIES = 500
NODE = """
const fs=require('node:fs');
const {audit}=require('./game_nba_ats_validation');
try{
 const x=JSON.parse(fs.readFileSync(0,'utf8'));
 const report=audit(x.forecasts,x.entries,{asOf:x.asOf,settlementVerified:false});
 process.stdout.write(JSON.stringify(report));
}catch{process.exitCode=1;}
"""


def run(store, ledger, now, runner=subprocess.run):
    if now.utcoffset() is None or not isinstance(ledger.get("records"),list):
        raise ValueError("Invalid audit input")
    query = urlencode({"select": COLUMNS, "sport":"eq.NBA", "market":"eq.spreads",
                       "cohort":"in.(scheduled_primary,scheduled_candidate)",
                       "recorded_at":"lte."+now.isoformat(),"order":"entry_key.asc",
                       "limit":MAX_ENTRIES+1})
    rows = store._request(TABLE+"?"+query)
    if not isinstance(rows,list) or len(rows)>MAX_ENTRIES:
        return {"status":"PRIVATE_AUDIT_LIMIT_OR_UNAVAILABLE","provider_requests":0,"db_reads":1}
    forecast_keys=("key","sport","mode","group","engine_version","model_version","game_id",
                   "starts_at","captured_at","home_team","away_team","draws","forecast",
                   "nba_score_distribution","grade")
    forecasts=[{k:r[k] for k in forecast_keys if k in r} for r in ledger["records"]
               if isinstance(r,dict) and r.get("sport")=="NBA"]
    payload = json.dumps({"forecasts":forecasts,"entries":rows,
                          "asOf":now.isoformat()},allow_nan=False)
    result = runner(["node","-e",NODE],input=payload,text=True,capture_output=True,
                    timeout=45,check=False,env={"PATH":os.environ.get("PATH","")})
    if result.returncode or len(result.stdout)>100000:
        raise ValueError("Private audit evaluation failed")
    output = json.loads(result.stdout)
    # Only explicitly enumerated aggregate counts cross the private boundary.
    if output.get("version")!="nba-ats-calibration-research-v1" or output.get("status")!="SETTLEMENT_UNVERIFIED" or output.get("groups")!=[]:
        raise ValueError("Unexpected private audit result")
    fields=("spread_entries","duplicate_or_ambiguous","missing_forecast","forecast_mismatch",
            "invalid_pair_or_timing","missing_distribution","awaiting_grade","invalid_grade","eligible")
    counts=output.get("coverage",{})
    if set(counts)!=set(fields) or any(type(counts[k]) is not int or not 0<=counts[k]<=MAX_ENTRIES for k in fields):
        raise ValueError("Unexpected private audit counts")
    if counts["spread_entries"]!=len(rows) or sum(counts[k] for k in fields if k!="spread_entries")!=len(rows):
        raise ValueError("Private audit coverage did not reconcile")
    return {"status":"SETTLEMENT_UNVERIFIED","coverage":counts,"provider_requests":0,
            "db_reads":1,"promotion":False}


def safe_failure(exc):
    # Only a fixed classification, never the exception text/response body.
    if isinstance(exc,StoreUnavailable):
        match=re.fullmatch(r"Private store HTTP ([45][0-9]{2})",str(exc))
        if match:
            return "PRIVATE_STORE_HTTP_"+match.group(1)
        if str(exc)=="Missing or unexpected private store configuration":
            return "PRIVATE_STORE_CONFIGURATION_UNAVAILABLE"
        return "PRIVATE_STORE_TRANSPORT_OR_RESPONSE_UNAVAILABLE"
    if isinstance(exc,FileNotFoundError):
        return "AUDIT_INPUT_MISSING"
    if isinstance(exc,subprocess.TimeoutExpired):
        return "AUDIT_EVALUATION_TIMEOUT"
    if isinstance(exc,ValueError):
        if str(exc)=="Private audit evaluation failed":
            return "AUDIT_EVALUATION_FAILED"
        if str(exc)=="Private audit coverage did not reconcile":
            return "AUDIT_COVERAGE_MISMATCH"
        return "AUDIT_INPUT_OR_RESULT_INVALID"
    return "AUDIT_UNAVAILABLE"


def main():
    try:
        ledger=json.loads(Path(sys.argv[1]).read_text())
        store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
        out=run(store,ledger,dt.datetime.now(dt.timezone.utc))
        print("NBA_ATS_PRIVATE_AUDIT",json.dumps(out,separators=(",",":")))
    except Exception as exc:
        # Never print exceptions or captured stderr: they could contain private rows.
        print("NBA_ATS_PRIVATE_AUDIT",json.dumps({"status":safe_failure(exc),"provider_requests":0},separators=(",",":")))
        raise SystemExit(1) from None


if __name__=="__main__":
    main()
