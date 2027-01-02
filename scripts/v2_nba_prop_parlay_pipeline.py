"""Private NBA player-containing ticket research; no calls, storage or promotion.

Caller authenticates the private board, crosswalk and frozen publication.
No payout EV: DNP/void treatment and combined book prices are not proven.
"""
from copy import deepcopy
from datetime import datetime, timezone, timedelta
import json
import os
import subprocess

from scripts.v2_nba_game_parlay_pipeline import _payload, ROOT, _group_tickets, _cross_game_bounds, _bridge as game_bridge
from scripts.propline_provider import stamp
from scripts.v2_nba_research_pipeline import run_capture
from scripts.v2_parlay_candidates import construct
from scripts.v2_settlement_scope import GAME_MARKETS
from scripts.v2_nba_prop_markets import CORE_PROP_MARKETS, SUPPORTED_PROP_MARKETS, selected_prop_markets
from scripts.v2_parlay_pricing import TicketQuote, evaluate as evaluate_price
from scripts.v2_market_contracts import aware
from scripts.v2_nba_player_crosswalk import provider_name_key
from scripts.v2_nba_private_feed import build_feed,empty as held_feed,MAX_TICKETS as FEED_TICKET_LIMIT

MAX_TICKETS=64
HELD={"ALIGNED_RECEIPT_UNVERIFIED","PUBLICATION_UNVERIFIED","FIXTURE_UNVERIFIED",
      "QUOTE_CHRONOLOGY_UNVERIFIED","INVALID_TICKET_MARKET","PLAYER_IDENTITY_UNVERIFIED",
      "PLAYER_EVIDENCE_HELD","PLAYER_EVIDENCE_REQUIRED","ALIGNED_EVIDENCE_INVALID"}

def validate_joint(row,n,markets=None):
    if not isinstance(row,dict) or set(row)!={"status","joint"}:
        raise ValueError("Malformed aligned response")
    if row["status"] in HELD and row["joint"] is None:
        return row
    j=row["joint"]
    if (row["status"]!="ALIGNED_RESEARCH_VERIFIED" or not isinstance(j,dict) or
        set(j)!={"status","draws","all_win_count","all_win_probability","identity_valid_until","outcome_counts","settlement_verified","validated","promotion"} or
        not stamp(j["identity_valid_until"]) or j["status"]!="RESEARCH_ONLY" or type(j["draws"]) is not int or j["draws"]!=100000 or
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
        if markets is not None and any(v=="no_action" and m not in SUPPORTED_PROP_MARKETS for v,m in zip(key,markets)):
            raise ValueError("Non-participation on a game leg")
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
        if q.contract.market in SUPPORTED_PROP_MARKETS:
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
        if p.returncode or len(p.stdout.encode())>2000000: raise ValueError("Bridge unavailable")
        rows=json.loads(p.stdout)
        if not isinstance(rows,list) or len(rows)!=len(tickets): raise ValueError("Coverage mismatch")
        return [validate_joint(r,len(t["legs"]),[q.contract.market for q in t["legs"]]) for r,t in zip(rows,tickets)]
    except (OSError,ValueError,TypeError,KeyError,OverflowError,AttributeError,subprocess.SubprocessError):
        return [{"status":"ALIGNED_EVIDENCE_INVALID","joint":None} for _ in tickets]

def _evaluate_groups(evidence,game_receipt,game_publication,groups,events,captured_at,now):
    # One aligned run per fixture for every group containing a player. Never
    # splice independently simulated scores onto a player draw or choose the
    # engine according to which probability looks better.
    aligned=[i for i,t in enumerate(groups) if any(q.contract.market in SUPPORTED_PROP_MARKETS for q in t["legs"])]
    aligned_set=set(aligned)
    game=[i for i in range(len(groups)) if i not in aligned_set]
    result=[None]*len(groups)
    if aligned:
        rows=_evaluate(evidence,[groups[i] for i in aligned],events,captured_at,now)
        for i,r in zip(aligned,rows):result[i]=r
    if game:
        rows=game_bridge(game_receipt,game_publication,[groups[i] for i in game],events,captured_at,now)
        for i,r in zip(game,rows):result[i]=r
    return result

def _group_diagnostics(ticket,groups,indices,results):
    out=[]
    for i in indices:
        g=groups[i];r=results[i];j=r["joint"]
        d={"leg_indices":[ticket["legs"].index(q) for q in g["legs"]],"status":r["status"],
           "source":"ALIGNED_PLAYER_GAME" if any(q.contract.market in SUPPORTED_PROP_MARKETS for q in g["legs"]) else "FROZEN_GAME_SCORE"}
        if j is not None:
            d.update(draws=j["draws"],
                no_action_draws=sum(b["count"] for b in j["outcome_counts"] if "no_action" in b["outcomes"]),
                push_draws=sum(b["count"] for b in j["outcome_counts"] if "push" in b["outcomes"]))
        out.append(d)
    return out

def ticket_formats(kind,legs):
    """ALL is the default dashboard breadth policy, not a ticket kind."""
    if type(legs) is not int or not 2<=legs<=6:
        raise ValueError("Invalid leg count")
    if kind=="ALL" and legs==2:
        return (("SGP",2),("MULTI_GAME",2),("MIXED",3))
    if kind not in ("SGP","MULTI_GAME","MIXED") or (kind=="SGP" and legs>3) or (kind=="MIXED" and legs<3):
        raise ValueError("Invalid parlay format")
    return ((kind,legs),)

def run_prop_parlays(board,captured_at,receipt_id,*,verified_settlement,evidence,
                     game_receipt=None,game_publication=None,legs=2,kind="SGP",
                     max_pool=16,max_tickets=64,prop_markets=CORE_PROP_MARKETS,expanded_archive=None,ticket_quotes=(),include_private_feed=False,include_game_tickets=False,clock=lambda:datetime.now(timezone.utc)):
    """Cross-book screen, then exact same-game group counts or cross-game bounds.

    Each game group is resolved independently using a verified pregame receipt.
    Pure game groups use the existing frozen game-score evidence. Player
    groups use only aligned player/game draws. No settlement or payout EV.
    """
    formats=ticket_formats(kind,legs)
    if (type(include_game_tickets) is not bool or type(include_private_feed) is not bool or type(max_tickets) is not int or
        not 1<=max_tickets<=MAX_TICKETS or not isinstance(evidence,(list,tuple)) or len(evidence)>16):
        raise ValueError("Invalid player parlay policy")
    selected=selected_prop_markets(prop_markets)
    if not isinstance(ticket_quotes,(tuple,list)) or len(ticket_quotes)>64 or any(
        not isinstance(q,TicketQuote) or not isinstance(q.contracts,tuple) or not 2<=len(q.contracts)<=6 for q in ticket_quotes):
        raise ValueError("Invalid combined price evidence")
    now=clock();board=deepcopy(board);evidence=deepcopy(evidence)
    ticket_quotes=deepcopy(ticket_quotes)
    game_receipt=deepcopy(game_receipt);game_publication=deepcopy(game_publication)
    cap=run_capture(board,captured_at,receipt_id,verified_settlement=verified_settlement,clock=lambda:now,prop_markets=selected,expanded_archive=expanded_archive)
    out={"status":"RESEARCH_ONLY","capture_status":cap["capture_status"],"reason":cap["reason"],
         "eligible_combinations":0,"tickets":[],"plays":[],"promotion":False}
    if "expanded_archive_status" in cap:
        out["expanded_archive_status"]=cap["expanded_archive_status"]
        out["archived_expanded_pairs"]=cap["archived_expanded_pairs"]
    if cap["capture_status"]!="ANALYZED":
        if include_private_feed:out["private_feed"]=held_feed(cap["reason"])
        return out
    out["prop_market_coverage"]=cap["prop_market_coverage"]
    pool=[(r["target_quote"],r["decision"]["conservative_conditional_ev"])
          for r in cap["slate"]["research_candidates"] if r["contract"].market in (*selected,*GAME_MARKETS)]
    # One bounded enumeration per format/family, one shared evidence batch.
    game_pool=[(q,score) for q,score in pool if q.contract.market in GAME_MARKETS] if include_game_tickets else []
    families=[];eligible_player=eligible_game=0
    truncated=len(pool)>max_pool or len(game_pool)>max_pool
    for mode,n in formats:
        built=construct(pool,now,legs=n,kind=mode,max_pool=max_pool,max_tickets=max_tickets,
                        require_player=True,max_same_game=3)
        families.append(built["tickets"])
        eligible_player+=built["eligible_combinations"]
        if include_game_tickets:
            game=construct(game_pool,now,legs=n,kind=mode,max_pool=max_pool,max_tickets=max_tickets,
                           require_player=False,max_same_game=3)
            families.append(game["tickets"])
            eligible_game+=game["eligible_combinations"]
    # Round-robin across formats and families. The first 20 entries can be
    # projected without one abundant format crowding out the other formats.
    tickets=[family[i] for i in range(max(map(len,families))) for family in families
             if i<len(family)][:max_tickets]
    eligible=eligible_player+eligible_game
    if include_game_tickets:
        out.update(eligible_player_combinations=eligible_player,eligible_game_combinations=eligible_game)
    out.update(eligible_combinations=eligible,search_truncated=truncated or eligible>len(tickets))
    if not tickets:
        if include_private_feed:
            finished=clock()
            scope_ok=(aware(finished) and now<=finished and finished-captured_at<=timedelta(minutes=5) and
                      verified_settlement.approved(now)==verified_settlement.approved(finished))
            out["private_feed"]=build_feed(board,cap["slate"]["research_candidates"],[],
                captured_at=captured_at,now=finished,settlement=verified_settlement,scope_ok=scope_ok)
        return out
    events={str(e["id"]):e for e in board}
    groups,layout=_group_tickets(tickets)
    rows=_evaluate_groups(evidence,game_receipt,game_publication,groups,events,captured_at,now)
    finished=clock()
    scope_ok=(aware(finished) and now<=finished and finished-captured_at<=timedelta(minutes=5) and
              verified_settlement.approved(now)==verified_settlement.approved(finished))
    for t,indices in zip(tickets,layout):
        group_rows=[rows[i] for i in indices]
        multi=len(indices)>1
        identity_expired=scope_ok and any(r["joint"] is not None and
            r["status"]=="ALIGNED_RESEARCH_VERIFIED" and finished>=stamp(r["joint"]["identity_valid_until"]) for r in group_rows)
        if not scope_ok or identity_expired or any(finished>=q.start or finished-q.observed>timedelta(minutes=5) for q in t["legs"]):
            r={"status":"EVALUATION_EXPIRED","joint":None}
        elif not multi:
            r=group_rows[0]
        elif any(g["joint"] is None for g in group_rows):
            r={"status":"GAME_GROUP_EVIDENCE_HELD","joint":None}
        else:
            r={"status":"CROSS_GAME_BOUNDS_ONLY","joint":_cross_game_bounds([g["joint"] for g in group_rows])}
        row={**t,"status":"PASS","joint_status":r["status"],"joint":r["joint"],
             "diagnostics":None,"promotion":False}
        # Never synthesize a ticket price or treat all-win frequency as return.
        contracts={q.contract for q in t["legs"]}
        try:
            matches=[q for q in ticket_quotes if len(q.contracts)==len(contracts) and set(q.contracts)==contracts]
            row["quote_status"]="ACTUAL_TICKET_QUOTE_REQUIRED"
            if len(matches)>1:
                row["quote_status"]="INVALID_OR_AMBIGUOUS_COMBINED_QUOTE"
            elif len(matches)==1:
                q=matches[0]
                if type(q.price) is not int or not 100<=abs(q.price)<=100000:
                    raise ValueError("Invalid combined American price")
                if r["status"]=="EVALUATION_EXPIRED":
                    row["quote_status"]="EVALUATION_EXPIRED"
                else:
                    row["diagnostics"]=evaluate_price(t["legs"],q,finished)
                    row["quote_status"]="ACTUAL_QUOTE_DIAGNOSTIC_ONLY"
        except (TypeError,ValueError,AttributeError):
            row["quote_status"]="INVALID_OR_AMBIGUOUS_COMBINED_QUOTE"
        if multi:
            row["group_statuses"]=[g["status"] for g in group_rows]
            if r["joint"] is not None:row["group_diagnostics"]=_group_diagnostics(t,groups,indices,rows)
        out["tickets"].append(row)
    if include_private_feed:
        candidates=cap["slate"]["research_candidates"]
        if include_game_tickets:
            # Both search pools fit the 40-row projection. Retain legs before
            # unrelated candidates so lower-ranked game tickets stay visible.
            used={q.contract for t in out["tickets"][:FEED_TICKET_LIMIT] for q in t["legs"]}
            candidates=sorted(candidates,key=lambda r:r["contract"] not in used)
        out["private_feed"]=build_feed(board,candidates,out["tickets"],captured_at=captured_at,now=finished,
                                       settlement=verified_settlement,scope_ok=scope_ok)
    return out

def run_prop_sgps(board,captured_at,receipt_id,*,verified_settlement,evidence,
                  legs=2,max_pool=16,max_tickets=64,prop_markets=CORE_PROP_MARKETS,expanded_archive=None,ticket_quotes=(),clock=lambda:datetime.now(timezone.utc)):
    return run_prop_parlays(board,captured_at,receipt_id,verified_settlement=verified_settlement,
                            evidence=evidence,legs=legs,kind="SGP",max_pool=max_pool,max_tickets=max_tickets,
                            prop_markets=prop_markets,expanded_archive=expanded_archive,ticket_quotes=ticket_quotes,clock=clock)
