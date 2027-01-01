"""Bounded bridge to the private board. Read-only by default; opt-in private persistence only."""
import datetime as dt
import json
import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlencode
from scripts.propline_provider import stamp
from scripts.propline_store import PrivateStore
from scripts.v2_nba_ats_audit import safe_failure
from scripts.v2_nba_binding_persistence import persist

SPORT="basketball_nba"
PAGE=8
MAX_CHUNKS=36
MAX_QUOTES=50000
FIELDS=("frozen","not_pregame","stale_board","missing_fixture","ambiguous_fixture",
        "missing_or_ambiguous_pair","quote_precedes_forecast","invalid_quote","bound")
GAME_MARKETS=("spreads","h2h","totals")
NODE="""
const fs=require('node:fs'),m=require('./game_nba_board_binding');
try{const x=JSON.parse(fs.readFileSync(0,'utf8'));
 const now=Date.parse(x.asOf);
 if(x.preflight)process.stdout.write(JSON.stringify({pregame:m.eligible(x.receipt,now).length,frozen:x.receipt.records.length}));
 else if(x.gameMarkets)process.stdout.write(JSON.stringify(m.gameMarketCoverage(x.receipt,x.manifest,x.chunks,now)));
 else {const bound=m.bind(x.receipt,x.manifest,x.chunks,now);
  process.stdout.write(JSON.stringify(x.persist?bound:bound.report));}
}catch{process.exitCode=1;}
"""
def node(payload,runner):
    result=runner(["node","-e",NODE],input=json.dumps(payload,allow_nan=False),text=True,capture_output=True,
                  timeout=45,check=False,env={"PATH":os.environ.get("PATH","")})
    if result.returncode or len(result.stdout)>(200000 if payload.get("persist") else 20000):
        raise ValueError("Private audit evaluation failed")
    return json.loads(result.stdout)

def run(store,receipt,clock=lambda:dt.datetime.now(dt.timezone.utc),runner=subprocess.run,*,persist_enabled=False,game_markets=False):
    if persist_enabled and game_markets:
        raise ValueError("Game market coverage is read-only")
    now=clock()
    verify=node({"receipt":receipt,"preflight":True,"asOf":now.isoformat()},runner)
    frozen,pregame=verify.get("frozen"),verify.get("pregame")
    if type(frozen) is not int or type(pregame) is not int or not 0<=pregame<=frozen<=50:
        raise ValueError("Invalid audit input")
    if not pregame:
        return {"status":"NO_ELIGIBLE_PREGAME_FORECASTS","frozen":frozen,"db_reads":0,"db_writes":0,"provider_requests":0,"promotion":False}
    manifests=store._request("prop_shop_odds_board_manifest?select=sport,fetched_at,quote_count&sport=eq."+SPORT)
    reads=1
    if not isinstance(manifests,list) or len(manifests)!=1:
        return {"status":"BOARD_MANIFEST_UNAVAILABLE","db_reads":reads,"db_writes":0,"provider_requests":0,"promotion":False}
    manifest=manifests[0]
    t=stamp(manifest.get("fetched_at"))
    now=clock()
    count=manifest.get("quote_count")
    if manifest.get("sport")!=SPORT or not t or not dt.timedelta(0)<=now-t<=dt.timedelta(minutes=5) or type(count) is not int or not 1<=count<=MAX_QUOTES:
        return {"status":"BOARD_STALE_OR_INVALID","db_reads":reads,"db_writes":0,"provider_requests":0,"promotion":False}
    chunks=[]
    for offset in range(0,MAX_CHUNKS+1,PAGE):
        size=min(PAGE,MAX_CHUNKS+1-offset)
        query=urlencode({"select":"sport,fetched_at,provider_event_id,chunk_index,quote_count,markets","sport":"eq."+SPORT,
           "fetched_at":"eq."+manifest["fetched_at"],"order":"provider_event_id.asc,chunk_index.asc","limit":size,"offset":offset})
        page=store._request("prop_shop_odds_board_chunks?"+query)
        reads+=1
        if not isinstance(page,list) or len(page)>size:
            raise ValueError("Invalid private board page")
        chunks.extend(page)
        if len(chunks)>MAX_CHUNKS:
            return {"status":"BOARD_CHUNK_LIMIT","db_reads":reads,"db_writes":0,"provider_requests":0,"promotion":False}
        if len(page)<size: break
    result=node({"receipt":receipt,"manifest":manifest,"chunks":chunks,"asOf":clock().isoformat(),"persist":persist_enabled,"gameMarkets":game_markets},runner)
    if game_markets:
        return validate_game_market_report(result,frozen,reads)
    report=result.get("report",{}) if persist_enabled else result
    c=report.get("coverage",{})
    if report.get("schema")!="nba-private-board-binding-v1" or set(c)!=set(FIELDS) or any(type(c[k]) is not int or not 0<=c[k]<=frozen for k in FIELDS) or c["frozen"]!=frozen or sum(c[k] for k in FIELDS if k!="frozen")!=frozen or report.get("settlement_verified") is not False or report.get("promotion") is not False:
        raise ValueError("Private audit coverage did not reconcile")
    out={"status":"RESEARCH_BINDINGS_VALIDATED_IN_MEMORY" if c["bound"] else "NO_VALID_PREGAME_BINDINGS",
            "coverage":{k:c[k] for k in FIELDS},"settlement_verified":False,"db_reads":reads,"db_writes":0,"provider_requests":0,"promotion":False}
    if persist_enabled:
        entries=result.get("privateEntries")
        if not isinstance(entries,list) or len(entries)!=c["bound"]:
            raise ValueError("Private audit coverage did not reconcile")
        saved=persist(store,receipt,entries,clock())
        out["db_reads"]+=saved["db_reads"]
        out["db_writes"]=saved["db_writes"]
        out["persistence"]={k:saved[k] for k in ("inserted","identical_existing","conflicting_existing")}
        if c["bound"]:
            out["status"]="IMMUTABLE_BINDING_CONFLICT" if saved["conflicting_existing"] else "RESEARCH_BINDINGS_PERSISTED"
    return out

def validate_game_market_report(result,frozen,reads):
    coverage=result.get("coverage")
    fields=set(FIELDS)-{"frozen"}
    if (result.get("schema")!="nba-private-game-market-coverage-v1" or
        type(result.get("frozen")) is not int or result["frozen"]!=frozen or
        result.get("settlement_verified") is not False or result.get("promotion") is not False or
        not isinstance(coverage,dict) or set(coverage)!=set(GAME_MARKETS)):
        raise ValueError("Invalid game market coverage")
    for c in coverage.values():
        if (not isinstance(c,dict) or set(c)!=fields or
            any(type(v) is not int or not 0<=v<=frozen for v in c.values()) or sum(c.values())!=frozen):
            raise ValueError("Invalid game market coverage")
    return {"status":"GAME_MARKET_COVERAGE_CHECKED","frozen":frozen,
            "coverage":{m:{k:coverage[m][k] for k in FIELDS if k!="frozen"} for m in GAME_MARKETS},
            "settlement_verified":False,"db_reads":reads,"db_writes":0,"provider_requests":0,"promotion":False}

def main():
    try:
        receipt=json.loads(Path(sys.argv[1]).read_text())
        if len(sys.argv)==3 and sys.argv[2]=="--receipt-only":
            proof=node({"receipt":receipt,"preflight":True,"asOf":dt.datetime.now(dt.timezone.utc).isoformat()},subprocess.run)
            result={"status":"RECEIPT_VERIFIED_PRIVATE_READ_NOT_RUN","frozen":proof["frozen"],"pregame":proof["pregame"],"db_reads":0,"db_writes":0,"provider_requests":0,"promotion":False}
        elif len(sys.argv)==2 or (len(sys.argv)==3 and sys.argv[2] in ("--persist-validated","--game-market-coverage")):
            store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
            result=run(store,receipt,persist_enabled=sys.argv[2:]==["--persist-validated"],game_markets=sys.argv[2:]==["--game-market-coverage"])
        else:
            raise ValueError("Invalid audit input")
        print("NBA_PRIVATE_BOARD_BINDING",json.dumps(result,separators=(",",":")))
    except Exception as exc:
        print("NBA_PRIVATE_BOARD_BINDING",json.dumps({"status":safe_failure(exc),"provider_requests":0,"promotion":False},separators=(",",":")))
        raise SystemExit(1) from None

if __name__=="__main__":
    main()
