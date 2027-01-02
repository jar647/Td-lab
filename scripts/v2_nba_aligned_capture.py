"""One explicit NBA V2 pregame simulation and optional private publication.

Trusted server operator only. Inputs are authenticated, immutable source
snapshots, not client uploads. No provider/AI calls, scheduler, raw receipt
files, public artifacts, betting decisions, automatic retry or promotion.
The CLI is diagnostic-only; live publication requires the authenticated
GitHub and hosted catalog callbacks in the same private process.
"""
import argparse
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import subprocess

from scripts.nba_crossbook_coverage_probe import stamp
from scripts.v2_nba_ai_context import fresh
from scripts.v2_nba_player_crosswalk import build_crosswalk
from scripts.v2_nba_private_receipts import ReceiptSession, compact, prepare, MAX_PAYLOAD
from scripts.v2_nba_recovery_operator import collect_github, head
from scripts.v2_nba_release_readiness import schema_verified, rest_verified

ROOT=Path(__file__).resolve().parent.parent
MAX_INPUT=32_000_000
WINDOW=timedelta(hours=6)
SOURCE_FILES=("nba_games.json","nba_injuries.json","nba_rosters.json","nba_game_context.json")


def utcnow(): return datetime.now(timezone.utc)


def report(status,**values):
    return {"status":status,"provider_requests":0,"db_reads":0,"db_writes":0,"catalog_checks":0,
            "promotion":False,"plays":[],**values}


def require(ok):
    if not ok: raise ValueError("Aligned capture held")


def clean_env():
    # Do not expose credentials, NODE_OPTIONS or shell configuration to Node.
    allowed=("PATH","HOME","SYSTEMROOT","SystemRoot","WINDIR","TMPDIR","TEMP","TMP")
    return {k:os.environ[k] for k in allowed if k in os.environ}


def _branch_checkout():
    """Run only from a trusted clean checkout of the authenticated V2 tip."""
    def run(*args):
        return subprocess.check_output(["git",*args],cwd=ROOT,env=clean_env(),
            stderr=subprocess.DEVNULL,timeout=10,text=True).strip()
    require(not run("status","--porcelain","--untracked-files=no"))
    return run("rev-parse","HEAD")


class CaptureHeld(Exception):
    def __init__(self,status,details=None):
        super().__init__(status);self.details=details or {}


def size_diagnostic(raw):
    require(0<len(raw)<=1024)
    j=json.loads(raw)
    fields={"payload_bytes","eligible_players","market_vectors","game_vector_bytes","participation_bytes",
            "base_vector_bytes","combined_vector_bytes"}
    require(isinstance(j,dict) and set(j)==fields and all(type(v) is int and 0<=v<=MAX_INPUT for v in j.values())
            and j["payload_bytes"]>MAX_PAYLOAD and 1<=j["eligible_players"]<=50 and
            j["eligible_players"]<=j["market_vectors"]<=11*j["eligible_players"] and
            sum(j[k] for k in ("game_vector_bytes","participation_bytes","base_vector_bytes","combined_vector_bytes"))<=j["payload_bytes"])
    return j


def _bridge(payload):
    raw=compact(payload)
    require(len(raw)<=MAX_INPUT)
    proc=subprocess.run(["node",str(ROOT/"game_nba_aligned_prop_evidence.js"),"--capture-private"],
        input=raw,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,env=clean_env(),cwd=ROOT,timeout=180)
    if proc.returncode==2:raise CaptureHeld("HOLD_RECEIPT_SIZE",size_diagnostic(proc.stdout))
    if proc.returncode==3 and not proc.stdout:raise CaptureHeld("HOLD_NO_ELIGIBLE_PLAYERS")
    require(proc.returncode==0 and 0<len(proc.stdout)<=MAX_PAYLOAD)
    return json.loads(proc.stdout)


def _injury_snapshot(snapshot,now):
    return (isinstance(snapshot,dict) and snapshot.get("source")=="ESPN" and snapshot.get("status")=="ok"
            and isinstance(snapshot.get("injuries"),list) and fresh(snapshot.get("generated_at"),now,timedelta(hours=12)))


def _capture(feed,injuries,roster,context,game_id,clock):
    """Return aggregate diagnostics plus private in-memory receipt, never log it."""
    try:
        now=clock()
        games=[g for g in feed["games"] if str(g.get("id"))==game_id]
        require(len(games)==1 and isinstance(game_id,str))
        game=games[0];tip=stamp(game.get("date"))
        if not tip or not timedelta(seconds=2)<tip-now<WINDOW:
            return report("HOLD_PREGAME_WINDOW"),None
        require(_injury_snapshot(injuries,now))
        injury_times={injuries["generated_at"]}
        availability=context.get("availability")
        # The model may use the fresher atomic ESPN availability snapshot.
        # Unknown or invalid fresher data cannot silently replace a valid report.
        if availability and isinstance(availability,dict):
            if (t:=stamp(availability.get("generated_at"))) and t>stamp(injuries["generated_at"]):
                require(_injury_snapshot(availability,now))
                injury_times.add(availability["generated_at"])
        crosswalk,coverage=build_crosswalk(feed,roster,context,game_id,now)
        if not coverage["identity_matches"]:
            return report("HOLD_NO_VERIFIED_IDENTITIES",identity_matches=0),None
    except Exception:
        return report("HOLD_SOURCE_EVIDENCE"),None
    try:
        r=_bridge({"game":game,"feed":feed,"injuries":injuries,"roster":roster,"context":context,"crosswalk":crosswalk})
        # Validate the exact generated receipt before permitting a future write.
        row,_=prepare(r);after=clock();start,end=stamp(r["started_at"]),stamp(r["completed_at"])
        require(r["fixture"]=={"game_id":game_id,"home_team":game["home"],"away_team":game["away"],"starts_at":game["date"]}
                and r["provider_event_id"] is None and now-timedelta(milliseconds=1)<=start<=end<=after
                and after-end<=timedelta(seconds=120) and timedelta(seconds=2)<tip-after<WINDOW)
        require(r["input_times"]["games"]==feed["generated_at"] and r["input_times"]["rosters"]==roster["generated_at"]
                and r["input_times"]["injuries"] in injury_times)
        bindings={p["provider_player_id"]:p for p in crosswalk["players"]}
        for p in r["players"]:
            require({k:v for k,v in p.items() if k not in ("participation","markets")}==bindings.get(p["provider_player_id"])
                    and after<stamp(p["valid_until"]))
        return report("PRIVATE_ALIGNED_CAPTURE_READY",identity_matches=coverage["identity_matches"],
            eligible_players=len(r["players"]),market_vectors=sum(len(p["markets"]) for p in r["players"]),
            derived_vectors=sum(m["values"]=="sum1" for p in r["players"] for m in p["markets"].values()),
            payload_bytes=len(row["payload"].encode("utf-8")),draws=r["draws"]),r
    except CaptureHeld as exc:
        return report(str(exc),identity_matches=coverage["identity_matches"],**exc.details),None
    except Exception:
        return report("HOLD_SIMULATION_OR_RECEIPT",identity_matches=coverage["identity_matches"]),None


def capture_diagnostic(feed,injuries,roster,context,game_id,*,clock=utcnow):
    """Read-only real simulation; discard private draws after validation."""
    summary,_=_capture(feed,injuries,roster,context,game_id,clock)
    return summary


def _catalog_ok(catalog,now):
    return (isinstance(catalog,dict) and set(catalog)=={"aligned_schema","observed_at"}
        and schema_verified(catalog["aligned_schema"],"aligned")
        and fresh(catalog["observed_at"],now,timedelta(seconds=60)))


def capture_and_publish(feed,injuries,roster,context,game_id,*,api,catalog_loader,transport_factory,clock=utcnow):
    """One live write only after current CI/REST, clean checkout and schema proof.

    api is an authenticated GitHub API transport, catalog_loader returns a
    newly observed authenticated aggregate hosted catalog check, and the
    transport factory creates the existing private ReceiptTransport. Only
    trusted private code supplies these callbacks and source snapshots.
    Return (aggregate summary, private evidence or None). Never log evidence.
    """
    catalog_checks=0
    try:
        git=collect_github(api,clock);tip=git["head_sha"]
        require(_branch_checkout()==tip and rest_verified(git["rest_proof"],clock(),tip))
        catalog_checks+=1;require(_catalog_ok(catalog_loader(),clock()))
    except Exception:
        return report("HOLD_RELEASE_OR_SCHEMA",catalog_checks=catalog_checks),None
    summary,r=_capture(feed,injuries,roster,context,game_id,clock)
    if r is None:return {**summary,"catalog_checks":catalog_checks},None
    session=None
    try:
        # Obtain current schema evidence again after the expensive simulation.
        catalog_checks+=1;catalog=catalog_loader()
        def authorize():
            require(_catalog_ok(catalog,clock()) and head(api)==tip and
                    rest_verified(git["rest_proof"],clock(),tip))
            return git["rest_proof"]
        authorize()
        session=ReceiptSession(transport_factory(),authorize,clock)
        e=session.publish(r)
        return {**summary,"status":"PRIVATE_ALIGNED_PUBLICATION_VERIFIED","db_writes":session.writes,"catalog_checks":catalog_checks},e
    except Exception:
        return {**summary,"status":"HOLD_PRIVATE_PUBLICATION","db_writes":session.writes if session else 0,"catalog_checks":catalog_checks},None


def read_sources(data_dir):
    # Read only known source files and apply the same aggregate input budget.
    left=MAX_INPUT;out=[]
    for name in SOURCE_FILES:
        with (Path(data_dir)/name).open("rb") as f:raw=f.read(left+1)
        require(len(raw)<=left);left-=len(raw);out.append(json.loads(raw))
    return out


def main():
    parser=argparse.ArgumentParser(description="Private NBA aligned simulation diagnostic (no writes)")
    parser.add_argument("--data-dir",required=True,help="Authenticated local NBA source snapshot directory")
    parser.add_argument("--game-id",required=True,help="Exact upcoming ESPN game ID")
    args=parser.parse_args()
    try:result=capture_diagnostic(*read_sources(args.data_dir),args.game_id)
    except Exception:result=report("HOLD_SOURCE_EVIDENCE")
    print("NBA_V2_ALIGNED_CAPTURE",json.dumps(result,separators=(",",":"),allow_nan=False))
    if result["status"]!="PRIVATE_ALIGNED_CAPTURE_READY":raise SystemExit(1)


if __name__=="__main__":main()
