"""Offline NFL context adapter; mappings must be independently verified."""
from datetime import timedelta
from nfl_live_injuries import INJURIES_URL, _stamp
from scripts.v2_context import Context, validate_context
from scripts.v2_market_contracts import aware

def adapt(contract, feed, player_map, event_map, now, start):
    if contract.sport!="NFL" or not aware(now) or not aware(start) or now>=start:
        raise ValueError("Invalid NFL context request")
    player=player_map.get(contract.participant)
    event=event_map.get(contract.event)
    if not all(isinstance(x,str) and x for x in (player,event)) or list(player_map.values()).count(player)!=1 or list(event_map.values()).count(event)!=1:
        raise ValueError("Unverified or ambiguous identity mapping")
    diagnostics=feed.get("diagnostics",{})
    observed=_stamp(diagnostics.get("observed_at"))
    updated=_stamp(diagnostics.get("source_updated_at"))
    if diagnostics.get("status")!="ok" or diagnostics.get("source")!=INJURIES_URL or not observed or not updated or not updated<=observed<=now or now-updated>timedelta(hours=1):
        raise ValueError("Unavailable or stale injury source")
    report=feed.get("reports",{}).get(player)
    injury="unknown"
    published=updated
    retrieved=observed
    if report is not None:
        published=_stamp(report.get("reportedAt"))
        retrieved=_stamp(report.get("observedAt"))
        if report.get("gameId")!=event or report.get("source")!=INJURIES_URL or report.get("status") not in ("OUT","DOUBTFUL","QUESTIONABLE") or not published or not retrieved or not published<=retrieved<=observed:
            raise ValueError("Invalid game-specific injury report")
        injury="uncertain"
    ctx=Context("NFL",contract.event,contract.participant,INJURIES_URL,published,retrieved,injury,"unknown","unknown")
    return validate_context(contract,ctx,now,start,{INJURIES_URL},max_age=timedelta(days=7))
