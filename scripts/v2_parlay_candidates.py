"""Bounded candidate enumeration; never publishes or prices a bet."""
from itertools import combinations
from math import isfinite
from scripts.v2_parlay_pricing import evaluate

def construct(candidates,now,*,legs=4,kind="MIXED",max_pool=16,max_tickets=64):
    if type(legs) is not int or not 2<=legs<=6 or kind not in ("SGP","MULTI_GAME","MIXED","ANY"):
        raise ValueError("Invalid ticket policy")
    if type(max_pool) is not int or not legs<=max_pool<=20 or type(max_tickets) is not int or not 1<=max_tickets<=256:
        raise ValueError("Invalid search budget")
    pool=[]
    seen=set()
    for q,score in candidates:
        if isinstance(score,bool) or not isfinite(score): raise ValueError("Invalid research score")
        if q.contract in seen: raise ValueError("Ambiguous candidate")
        seen.add(q.contract)
        pool.append((q,score))
    pool.sort(key=lambda x:(-x[1],repr(x[0].contract)))
    pool=pool[:max_pool]
    tickets=[]
    for group in combinations(pool,legs):
        qs=tuple(x[0] for x in group)
        try: result=evaluate(qs,None,now)
        except ValueError: continue
        if kind!="ANY" and result["kind"]!=kind: continue
        # Reject opposite sides of the same game market, including different lines.
        game_keys=[(q.contract.sport,q.contract.event,q.contract.market) for q in qs if not q.contract.market.startswith("player_")]
        if len(set(game_keys))!=len(game_keys): continue
        tickets.append({"legs":qs,"kind":result["kind"],"research_priority":min(x[1] for x in group),"status":"PASS"})
    tickets.sort(key=lambda t:(-t["research_priority"],repr(t["legs"])))
    return {"status":"RESEARCH_ONLY","tickets":tickets[:max_tickets],"eligible_combinations":len(tickets),"plays":[]}
