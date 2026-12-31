"""NBA game context from existing lineup snapshot; no external calls."""
from datetime import timedelta
from nba_model import timestamp
from scripts.v2_market_contracts import aware

def adapt(contract,feed,event_map,now,start):
    if contract.sport!="NBA" or contract.market not in ("h2h","spreads","totals") or not aware(now) or not aware(start) or now>=start:
        raise ValueError("Invalid game context")
    event=event_map.get(contract.event)
    if not event:
        raise ValueError("Missing event mapping")
    source=feed["sources"]["lineups"]
    game=feed["games"][event]
    retrieved=timestamp(source["retrieved_at"])
    observed=timestamp(game["observed_at"])
    if source.get("status")!="ok" or not retrieved<=observed<=now or now-retrieved>timedelta(hours=2) or timestamp(game["tipoff"])!=start:
        raise ValueError("Stale or mismatched game context")
    teams=game["teams"]
    if len(teams)!=2 or (contract.market!="totals" and contract.participant not in teams):
        raise ValueError("Team identity not verified")
    def confirmed_team(t):
        starters=t.get("starters",[])
        if t.get("status")!="CONFIRMED" or len(starters)!=5:
            return False
        if not all(isinstance(p,dict) and isinstance(p.get("nba_id"),str) and p["nba_id"].isdigit() and p.get("status")=="Confirmed" and p.get("availability")=="Active" for p in starters):
            return False
        return len({p["nba_id"] for p in starters})==5
    confirmed=all(confirmed_team(t) for t in teams.values())
    return {"injury":"unknown","lineup":"confirmed" if confirmed else "uncertain","role":"unknown"}
