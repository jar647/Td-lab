"""Real pregame identity/capture acceptance from existing public snapshots.

Does not fetch data, publish evidence, invent private publication, or pretend
diagnostic lines are bookmaker quotes. Only aggregate counts reach stdout.
"""
from datetime import datetime, timezone, timedelta
import json
from pathlib import Path
import subprocess
import sys
from scripts.v2_nba_player_crosswalk import build_crosswalk
from scripts.v2_nba_private_receipts import prepare
from scripts.nba_crossbook_coverage_probe import stamp

ROOT=Path(__file__).resolve().parent.parent
NODE=r"""
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
const {dir,crosswalk}=JSON.parse(fs.readFileSync(0,'utf8'));
const read=n=>JSON.parse(fs.readFileSync(path.join(dir,n),'utf8'));
const feed=read('nba_games.json'),rosters=read('nba_rosters.json'),ctx=read('nba_game_context.json'),inj=read('nba_injuries.json');
const game=feed.games.find(g=>String(g.id)===crosswalk.game_id);
const receipt=require('./game_nba_aligned_prop_evidence').captureAligned(game,feed,inj,rosters,ctx,crosswalk);
const out={status:'REAL_ALIGNED_CAPTURE_VERIFIED',draws:receipt.draws,players_with_evidence:receipt.players.length,
 market_sides:receipt.players.reduce((n,p)=>n+Object.values(p.markets).reduce((m,q)=>m+q.sides.length,0),0),
 diagnostic_joint_checked:0,provider_requests:0,db_requests:0,promotion:false,odds_independent:receipt.provider_event_id===null};
if(!receipt.players.length)throw Error('No supported player evidence');
const p=receipt.players[0],m=Object.values(p.markets)[0],N=100000,readBuf=s=>zlib.inflateRawSync(Buffer.from(s,'base64'),{maxOutputLength:N*2});
const [h,a,stats,played]=[receipt.home,receipt.away,m.values,p.participation].map(readBuf);
if([h,a,stats,played].some(b=>b.length!==N*2)||receipt.draws!==N)throw Error('Draw coverage mismatch');
// Arbitrary diagnostic threshold, not a book quote or expected return.
const bins={};for(let i=0;i<N;i++){const j=i*2,active=played.readUInt16LE(j),v=stats.readUInt16LE(j);
 if(active>1||(!active&&v!==0))throw Error('Participation mismatch');
 const x=!active?'no_action':v>10?'win':v<10?'loss':'push',sum=h.readUInt16LE(j)+a.readUInt16LE(j),
 y=sum>220?'win':sum<220?'loss':'push',key=x+'|'+y;bins[key]=(bins[key]||0)+1;}
if(Object.values(bins).reduce((s,n)=>s+n,0)!==N)throw Error('Outcome coverage mismatch');
out.diagnostic_joint_checked=1;process.stdout.write(JSON.stringify({out,receipt}));
"""

def run(data_dir,audit_only=False):
    now=datetime.now(timezone.utc);directory=Path(data_dir).resolve()
    read=lambda name:json.loads((directory/name).read_text())
    feed,rosters,context=(read(n) for n in ("nba_games.json","nba_rosters.json","nba_game_context.json"))
    games=sorted((g for g in feed["games"] if g.get("status")=="STATUS_SCHEDULED" and g.get("season_type")==2
        and (tip:=stamp(g.get("date"))) and now+timedelta(minutes=20)<tip<=now+timedelta(hours=24)),
        key=lambda g:(stamp(g["date"]),str(g["id"])))
    out={"status":"IDENTITY_SOURCE_HELD","scheduled_candidates":len(games),"verified_fixtures":0,
         "expected_starters":0,"identity_matches":0,"identity_held":0,"fixtures_held":0,"draws":0,
         "provider_requests":0,"db_requests":0,"promotion":False}
    selected=None
    for g in games:
        try:
            cross,counts=build_crosswalk(feed,rosters,context,str(g["id"]),now)
        except (ValueError,TypeError,KeyError,AttributeError):
            out["fixtures_held"]+=1;continue
        out["verified_fixtures"]+=1
        out["expected_starters"]+=counts["expected_starters"]
        out["identity_matches"]+=counts["identity_matches"]
        out["identity_held"]+=counts["held"]
        # Choose in chronological order by identity support only, never by
        # the simulation's result or prices.
        if selected is None and counts["identity_matches"]>=2:selected=cross
    if selected is None: return out
    if audit_only:return {**out,"status":"REAL_IDENTITY_SOURCE_VERIFIED"}
    try:
        p=subprocess.run(["node","--max-old-space-size=4096","-e",NODE],
            input=json.dumps({"dir":str(directory),"crosswalk":selected}),cwd=ROOT,
            text=True,capture_output=True,check=True,timeout=240)
        private=json.loads(p.stdout)
        result=private['out']
        storage_row,_=prepare(private['receipt'])
        result.update(storage_preflight='VERIFIED_OFFLINE',receipt_bytes=len(storage_row['payload'].encode('utf-8')))
        # Raw simulated evidence remains in this private process, never stdout.
        del private,storage_row
        if (result.get("status")!="REAL_ALIGNED_CAPTURE_VERIFIED" or result.get("draws")!=100000 or
            result.get("players_with_evidence",0)<1 or result.get("diagnostic_joint_checked")!=1 or
            result.get("odds_independent") is not True or result.get("promotion") is not False):
            raise ValueError("Incomplete real evidence")
        return {**out,**result}
    except (OSError,ValueError,TypeError,AttributeError,subprocess.SubprocessError):
        return {**out,"status":"REAL_ALIGNED_CAPTURE_HELD"}

if __name__=="__main__":
    try:
        audit="--audit-only" in sys.argv[2:];result=run(sys.argv[1],audit)
    except (OSError,ValueError,TypeError,KeyError,AttributeError,IndexError):
        result={"status":"INPUT_OR_RUNTIME_UNAVAILABLE","provider_requests":0,"db_requests":0,"promotion":False}
    print("NBA_REAL_PROP_ACCEPTANCE",json.dumps(result,separators=(",",":")))
    if result["status"] not in ("REAL_IDENTITY_SOURCE_VERIFIED","REAL_ALIGNED_CAPTURE_VERIFIED"):sys.exit(1)

