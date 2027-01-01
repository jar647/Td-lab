"""NBA-only game parlay research integrated with verified frozen score receipts.

No odds/API requests, no storage, no AI calls and no promotion. Callers must
authenticate the original board, publication metadata and real combined prices;
a digest alone is not a trusted timestamp. Results stay private.
"""
from copy import deepcopy
from datetime import datetime, timezone, timedelta
from math import isfinite, sqrt
import json
import os
from pathlib import Path
import subprocess
from statistics import NormalDist

from scripts.propline_provider import stamp
from scripts.v2_market_contracts import aware, quote_interval
from scripts.v2_nba_research_pipeline import run_capture
from scripts.v2_parlay_candidates import construct
from scripts.v2_parlay_pricing import TicketQuote, evaluate
from scripts.v2_settlement_scope import GAME_MARKETS

MAX_TICKETS=64
ROOT=Path(__file__).resolve().parent.parent
HELD={"FROZEN_RECEIPT_UNVERIFIED","PUBLICATION_UNVERIFIED","INVALID_TICKET_FIXTURE",
      "FIXTURE_UNVERIFIED","JOINT_DISTRIBUTION_UNAVAILABLE","QUOTE_CHRONOLOGY_UNVERIFIED",
      "INVALID_TICKET_MARKET","JOINT_EVIDENCE_INVALID"}

def _validate_joint(row,n):
    if not isinstance(row,dict) or set(row)!={"status","joint"}:
        raise ValueError("Invalid joint response")
    if row["status"] in HELD and row["joint"] is None:
        return row
    j=row["joint"]
    if row["status"]!="JOINT_RESEARCH_VERIFIED" or not isinstance(j,dict) or set(j)!={"status","draws","all_win_count","all_win_probability","monte_carlo_lower_bound","outcome_counts","settlement_verified","validated","promotion"}:
        raise ValueError("Invalid joint response")
    if (j["status"]!="RESEARCH_ONLY" or type(j["draws"]) is not int or j["draws"]!=100000 or
        any(j[k] is not False for k in ("settlement_verified","validated","promotion")) or
        not isinstance(j["outcome_counts"],list) or not 1<=len(j["outcome_counts"])<=3**n):
        raise ValueError("Invalid joint response")
    total=wins=0
    seen=set()
    for b in j["outcome_counts"]:
        if not isinstance(b,dict) or set(b)!={"outcomes","count"} or not isinstance(b["outcomes"],list) or len(b["outcomes"])!=n or any(x not in ("win","loss","push") for x in b["outcomes"]) or type(b["count"]) is not int or b["count"]<=0:
            raise ValueError("Invalid joint count")
        key=tuple(b["outcomes"])
        if key in seen: raise ValueError("Duplicate joint count")
        seen.add(key);total+=b["count"]
        if all(x=="win" for x in key): wins=b["count"]
    if total!=100000 or type(j["all_win_count"]) is not int or j["all_win_count"]!=wins:
        raise ValueError("Joint count mismatch")
    p=wins/total;z=1.96
    lower=max(0,(p+z*z/(2*total)-z*sqrt(p*(1-p)/total+z*z/(4*total*total)))/(1+z*z/total))
    for k,value in (("all_win_probability",p),("monte_carlo_lower_bound",lower)):
        v=j[k]
        if isinstance(v,bool) or not isinstance(v,(int,float)) or not isfinite(v) or abs(v-value)>1e-10:
            raise ValueError("Joint probability mismatch")
    return row

def _payload(ticket, events):
    q=ticket["legs"][0]
    e=events[q.contract.event]
    tip=stamp(e.get("commence_time"))
    if tip is None or any(x.contract.event!=q.contract.event or x.contract.sport!="NBA" or x.start!=tip or
                          x.contract.period!="full" for x in ticket["legs"]):
        raise ValueError("Invalid exact fixture")
    # Two distinct provider IDs claiming one exact fixture are ambiguous.
    fixture_ambiguous=sum(1 for other in events.values() if {other.get("home_team"),other.get("away_team")}=={e.get("home_team"),e.get("away_team")} and stamp(other.get("commence_time"))==tip)!=1
    legs=[]
    for x in ticket["legs"]:
        c=x.contract
        first,last=quote_interval(x)
        legs.append({"event":c.event,"market":c.market,"participant":c.participant,"side":c.side,
                     "line":None if c.line is None else float(c.line),"observed":first.isoformat(),
                     "last_observed":last.isoformat()})
    return {"provider_event_id":q.contract.event,"home":e["home_team"],"away":e["away_team"],
            "starts_at":tip.isoformat(),"fixture_ambiguous":fixture_ambiguous,"legs":legs}

def _bridge(receipt,publication,tickets,events,captured_at,now):
    try:
        payload={"receipt":receipt,"publication":publication,"capturedAt":captured_at.isoformat(),
                 "asOf":now.isoformat(),"tickets":[_payload(t,events) for t in tickets]}
        raw=json.dumps(payload,separators=(",",":"),allow_nan=False)
        if len(raw.encode())>16000000: raise ValueError("Input too large")
        p=subprocess.run(["node","game_nba_joint_parlay_bridge.js"],input=raw,text=True,capture_output=True,
                         cwd=ROOT,env={"PATH":os.environ.get("PATH","")},timeout=45,check=False)
        if p.returncode or len(p.stdout.encode())>1000000: raise ValueError("Bridge unavailable")
        rows=json.loads(p.stdout)
        if not isinstance(rows,list) or len(rows)!=len(tickets): raise ValueError("Coverage mismatch")
        return [_validate_joint(r,len(t["legs"])) for r,t in zip(rows,tickets)]
    except (OSError,ValueError,TypeError,KeyError,OverflowError,AttributeError,subprocess.SubprocessError):
        return [{"status":"JOINT_EVIDENCE_INVALID","joint":None} for _ in tickets]

def _cross_game_bounds(joints):
    """Bounds on the intersection, no assumed independence or shared draws.
    Simultaneous Wilson intervals cover sampling uncertainty approximately,
    not model error; Bonferroni does not require independent game estimates.
    """
    if not 2<=len(joints)<=6:
        raise ValueError("Invalid game group count")
    prob=[j["all_win_probability"] for j in joints]
    z=NormalDist().inv_cdf(1-.05/(2*len(joints)))
    intervals=[]
    for j,p in zip(joints,prob):
        n=j["draws"];den=1+z*z/n
        center=(p+z*z/(2*n))/den
        radius=z*sqrt(p*(1-p)/n+z*z/(4*n*n))/den
        intervals.append((max(0,center-radius),min(1,center+radius)))
    def frechet(lo,hi):
        upper=min(hi)
        return [min(upper,max(0,sum(lo)-(len(lo)-1))),upper]
    return {"status":"RESEARCH_INTERVAL_ONLY","game_groups":len(joints),
            "all_win_probability":None,"all_win_probability_bounds":frechet(prob,prob),
            "monte_carlo_bounds":frechet([a for a,b in intervals],[b for a,b in intervals]),
            "game_group_probabilities":[{"all_win_probability":j["all_win_probability"],"draws":j["draws"]} for j in joints],
            "cross_game_dependence_verified":False,"settlement_verified":False,"validated":False,"promotion":False}

def _group_tickets(tickets):
    """Deduplicate identical same-game groups; one verified bridge batch."""
    groups=[];indices={};layout=[]
    for t in tickets:
        by_game={}
        for q in t["legs"]:
            by_game.setdefault(q.contract.event,[]).append(q)
        ticket_indices=[]
        for event,qs in by_game.items():
            key=tuple(qs)
            if key not in indices:
                indices[key]=len(groups)
                groups.append({"legs":key})
            ticket_indices.append(indices[key])
        layout.append(ticket_indices)
    if len(groups)>MAX_TICKETS*6: raise ValueError("Group budget exceeded")
    return groups,layout

def run_game_parlays(board,captured_at,receipt_id,*,verified_settlement,receipt,publication,
                     ticket_quotes=(),legs=2,kind="SGP",max_pool=16,max_tickets=64,clock=lambda:datetime.now(timezone.utc)):
    """Cross-book candidates -> same-game groups -> actual joint evidence or bounds.
    Combined ticket quotes are supplied, never fetched or inferred from individual prices.
    """
    if (type(legs) is not int or not 2<=legs<=6 or kind not in ("SGP","MULTI_GAME","MIXED") or
        (kind=="SGP" and legs>3) or (kind=="MIXED" and legs<3) or
        type(max_tickets) is not int or not 1<=max_tickets<=MAX_TICKETS):
        raise ValueError("Invalid NBA game parlay policy")
    if not isinstance(ticket_quotes,(tuple,list)) or len(ticket_quotes)>MAX_TICKETS or any(not isinstance(q,TicketQuote) for q in ticket_quotes):
        raise ValueError("Invalid supplied combined quotes")
    now=clock()
    board=deepcopy(board)
    receipt=deepcopy(receipt);publication=deepcopy(publication)
    capture=run_capture(board,captured_at,receipt_id,verified_settlement=verified_settlement,clock=lambda:now)
    out={"status":"RESEARCH_ONLY","capture_status":capture["capture_status"],"reason":capture["reason"],
         "eligible_combinations":0,"tickets":[],"plays":[],"promotion":False}
    if capture["capture_status"]!="ANALYZED": return out
    pool=[(r["target_quote"],r["decision"]["conservative_conditional_ev"])
          for r in capture["slate"]["research_candidates"] if r["contract"].market in GAME_MARKETS]
    built=construct(pool,now,legs=legs,kind=kind,max_pool=max_pool,max_tickets=max_tickets)
    tickets=built["tickets"];out["eligible_combinations"]=built["eligible_combinations"]
    if not tickets: return out
    events={str(e["id"]):e for e in board}
    groups,layout=_group_tickets(tickets)
    evaluated=_bridge(receipt,publication,groups,events,captured_at,now)
    finished=clock()
    scope_ok=(aware(finished) and now<=finished and finished-captured_at<=timedelta(minutes=5) and
              verified_settlement.approved(now)==verified_settlement.approved(finished))
    for t,indices in zip(tickets,layout):
        group_evidence=[evaluated[i] for i in indices]
        multi=len(indices)>1
        if not scope_ok or any(finished>=q.start or finished-q.observed>timedelta(minutes=5) for q in t["legs"]):
            evidence={"status":"EVALUATION_EXPIRED","joint":None}
        elif not multi:
            evidence=group_evidence[0]
        elif any(x["joint"] is None for x in group_evidence):
            evidence={"status":"GAME_GROUP_EVIDENCE_HELD","joint":None}
        else:
            evidence={"status":"CROSS_GAME_BOUNDS_ONLY","joint":_cross_game_bounds([x["joint"] for x in group_evidence])}
        row={**t,"joint_status":evidence["status"],"joint":evidence["joint"],"diagnostics":None,
             "status":"PASS","promotion":False}
        if multi:
            row["group_statuses"]=[x["status"] for x in group_evidence]
        if evidence["joint"] is not None:
            # Exact combined ticket price or no payout calculation. Multiple
            # matching quotes are ambiguous rather than cherry-picked.
            contracts=tuple(q.contract for q in t["legs"])
            try:
                matches=[q for q in ticket_quotes if len(q.contracts)==len(contracts) and set(q.contracts)==set(contracts)]
                if len(matches)>1: raise ValueError("Ambiguous combined quote")
                quote=matches[0] if matches else None
                result=evaluate(t["legs"],quote,finished,evidence["joint"]["all_win_probability"])
                row["diagnostics"]=result
                if quote is not None:
                    if multi:
                        row["research_return_bounds_assuming_other_outcomes_lose"]=[
                            p/result["break_even"]-1 for p in evidence["joint"]["all_win_probability_bounds"]]
                        row["research_lower_return_assuming_other_outcomes_lose"]=evidence["joint"]["monte_carlo_bounds"][0]/result["break_even"]-1
                    else:
                        row["research_lower_return_assuming_other_outcomes_lose"]=evidence["joint"]["monte_carlo_lower_bound"]/result["break_even"]-1
            except (ValueError,TypeError,KeyError,AttributeError):
                row["quote_status"]="INVALID_OR_AMBIGUOUS_COMBINED_QUOTE"
        out["tickets"].append(row)
    return out

def run_game_sgps(board,captured_at,receipt_id,*,verified_settlement,receipt,publication,
                  ticket_quotes=(),legs=2,max_pool=16,max_tickets=64,clock=lambda:datetime.now(timezone.utc)):
    """Backward-compatible entry point for the exact same-game path."""
    return run_game_parlays(board,captured_at,receipt_id,verified_settlement=verified_settlement,
                            receipt=receipt,publication=publication,ticket_quotes=ticket_quotes,legs=legs,
                            kind="SGP",max_pool=max_pool,max_tickets=max_tickets,clock=clock)
