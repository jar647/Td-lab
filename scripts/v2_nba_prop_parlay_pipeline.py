"""Private NBA same-game player/game research; no calls, storage or promotion.

Caller authenticates the private board, crosswalk and frozen publication.
No payout EV: DNP/void treatment and combined book prices are not proven.
"""
from copy import deepcopy
from datetime import datetime, timezone, timedelta
import json
import os
import subprocess

from scripts.v2_nba_game_parlay_pipeline import _payload, ROOT
from scripts.v2_nba_research_pipeline import run_capture
from scripts.v2_parlay_candidates import construct
from scripts.v2_settlement_scope import GAME_MARKETS, MARKETS
from scripts.v2_market_contracts import aware
from scripts.v2_nba_player_crosswalk import provider_name_key

MAX_TICKETS=64
HELD={"ALIGNED_RECEIPT_UNVERIFIED","PUBLICATION_UNVERIFIED","FIXTURE_UNVERIFIED",
      "QUOTE_CHRONOLOGY_UNVERIFIED","INVALID_TICKET_MARKET","PLAYER_IDENTITY_UNVERIFIED",
      "PLAYER_EVIDENCE_HELD","PLAYER_EVIDENCE_REQUIRED","ALIGNED_EVIDENCE_INVALID"}

def validate_joint(row,n):
    if not isinstance(row,dict) or set(row)!={"status","joint"}:
        raise ValueError("Malformed aligned response")
    if row["status"] in HELD and row["joint"] is None:
        return row
    j=row["joint"]
    if (row["status"]!="ALIGNED_RESEARCH_VERIFIED" or not isinstance(j,dict) or
        set(j)!={"status","draws","all_win_count","all_win_probability","outcome_counts","settlement_verified","validated","promotion"} or
        j["status"]!="RESEARCH_ONLY" or type(j["draws"]) is not int or j["draws"]!=100000 or
        any(j[k] is not False for k in ("settlement_verified","validated","promotion")) or
        not isinstance(j["outcome_counts"],list) or not 1<=len(j["outcome_counts"])<=4**n):
        raise ValueError("Malformed aligned response")
    seen=set();total=wins=0
    for b in j["outcome_counts"]:
        if (not isinstance(b,dict) or set(b)!={"outcomes","count"} or not isinstance(b["outcomes"],list)
            or len(b["outcomes"])!=n or any(x not in ("win","loss","push","no_action") for x in b["outcomes"])
            or type(b["count"]) is not int or b["count"]<=0):
            raise ValueError("Invalid outcome bin")
        key=tuple(b["outcomes"])
        if key in seen: raise ValueError("Duplicate outcome bin")
        seen.add(key);total+=b["count"]
        if all(x=="win" for x in key): wins+=b["count"]
    if (total!=100000 or type(j["all_win_count"]) is not int or j["all_win_count"]!=wins or
        type(j["all_win_probability"]) not in (int,float) or j["all_win_probability"]!=wins/total):
        raise ValueError("Miscounted aligned probability")
    return row

def _verified_payload(ticket,events):
    p=_payload(ticket,events)
    for q,leg in zip(ticket['legs'],p['legs']):
        if q.contract.market in MARKETS:
            leg['name_key']=provider_name_key(events[q.contract.event],q.contract)
    return p

def _evaluate(evidence,tickets,events,captured_at,now):
    try:
        raw=json.dumps({"evidence":evidence,"tickets":[_verified_payload(t,events) for t in tickets],
                        "capturedAt":captured_at.isoformat(),"asOf":now.isoformat()},
                       separators=(",",":"),allow_nan=False)
        if len(raw.encode())>32000000: raise ValueError("Evidence too large")
        p=subprocess.run(["node","game_nba_aligned_prop_evidence.js"],input=raw,text=True,capture_output=True,
                         cwd=ROOT,env={"PATH":os.environ.get("PATH","")},timeout=45,check=False)
        if p.returncode or len(p.stdout.encode())>1000000: raise ValueError("Bridge unavailable")
        rows=json.loads(p.stdout)
        if not isinstance(rows,list) or len(rows)!=len(tickets): raise ValueError("Coverage mismatch")
        return [validate_joint(r,len(t["legs"])) for r,t in zip(rows,tickets)]
    except (OSError,ValueError,TypeError,KeyError,OverflowError,AttributeError,subprocess.SubprocessError):
        return [{"status":"ALIGNED_EVIDENCE_INVALID","joint":None} for _ in tickets]

def run_prop_sgps(board,captured_at,receipt_id,*,verified_settlement,evidence,
                  legs=2,max_pool=16,max_tickets=64,clock=lambda:datetime.now(timezone.utc)):
    if (type(legs) is not int or legs not in (2,3) or type(max_tickets) is not int or
        not 1<=max_tickets<=MAX_TICKETS or not isinstance(evidence,(list,tuple)) or len(evidence)>16):
        raise ValueError("Invalid player parlay policy")
    now=clock();board=deepcopy(board);evidence=deepcopy(evidence)
    cap=run_capture(board,captured_at,receipt_id,verified_settlement=verified_settlement,clock=lambda:now)
    out={"status":"RESEARCH_ONLY","capture_status":cap["capture_status"],"reason":cap["reason"],
         "eligible_combinations":0,"tickets":[],"plays":[],"promotion":False}
    if cap["capture_status"]!="ANALYZED": return out
    pool=[(r["target_quote"],r["decision"]["conservative_conditional_ev"])
          for r in cap["slate"]["research_candidates"] if r["contract"].market in (*MARKETS,*GAME_MARKETS)]
    # Enumerate the full bounded pool first, then limit player-containing
    # tickets so game-only combinations cannot crowd out prop research.
    # At most C(20,3)=1140 combinations; use the constructor's supported
    # ticket budget and report truncation explicitly, never claim exhaustivity.
    built=construct(pool,now,legs=legs,kind="SGP",max_pool=max_pool,max_tickets=256)
    eligible=[t for t in built["tickets"] if any(q.contract.market in MARKETS for q in t["legs"])]
    tickets=eligible[:max_tickets]
    out.update(eligible_combinations=len(eligible),search_truncated=built["eligible_combinations"]>len(built["tickets"]) or len(eligible)>max_tickets)
    if not tickets: return out
    events={str(e["id"]):e for e in board}
    rows=_evaluate(evidence,tickets,events,captured_at,now)
    finished=clock()
    scope_ok=(aware(finished) and now<=finished and finished-captured_at<=timedelta(minutes=5) and
              verified_settlement.approved(now)==verified_settlement.approved(finished))
    for t,r in zip(tickets,rows):
        if not scope_ok or any(finished>=q.start or finished-q.observed>timedelta(minutes=5) for q in t["legs"]):
            r={"status":"EVALUATION_EXPIRED","joint":None}
        out["tickets"].append({**t,"status":"PASS","joint_status":r["status"],"joint":r["joint"],
                               "diagnostics":None,"promotion":False})
    return out

