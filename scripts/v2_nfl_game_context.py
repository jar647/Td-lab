"""Consume scoped NFL score injury reports, not inferred healthy rosters."""
from datetime import timedelta
from scripts.propline_provider import stamp
from scripts.v2_market_contracts import aware
from nfl_live_injuries import INJURIES_URL

def adapt(contract,teams,event_map,fixture,now,start):
    if contract.sport!="NFL" or contract.market not in ("h2h","spreads","totals") or not aware(now) or not aware(start) or now>=start:
        raise ValueError("Invalid game context")
    event=event_map.get(contract.event)
    if not event or fixture.get("gameId")!=event or stamp(fixture.get("start"))!=start:
        raise ValueError("Unverified fixture")
    names=(fixture.get("home"),fixture.get("away"))
    if not all(isinstance(t,str) and t for t in names) or names[0]==names[1] or (contract.market!="totals" and contract.participant not in names):
        raise ValueError("Unverified teams")
    uncertain=False
    for team,opponent in (names,names[::-1]):
        data=teams[team]
        source=data["live_source"]
        seen=stamp(source.get("observed_at"))
        if source.get("source")!=INJURIES_URL or source.get("status")!="ok" or not seen or not now-timedelta(minutes=90)<=seen<=now:
            raise ValueError("Unavailable injury source")
        for row in data.get("reports",[]):
            if row.get("game_id")!=event or row.get("team")!=team or row.get("opponent")!=opponent:
                continue
            if row.get("designation") in ("OUT","DOUBTFUL","QUESTIONABLE","INACTIVE","IR","SUSPENDED"):
                uncertain=True
    return {"injury":"uncertain" if uncertain else "unknown","lineup":"unknown","role":"unknown"}
