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
    confirmed=all(t.get("status")=="CONFIRMED" and len(t.get("starters",[]))==5 and len(set(t["starters"]))==5 for t in teams.values())
    return {"injury":"unknown","lineup":"confirmed" if confirmed else "uncertain","role":"unknown"}
