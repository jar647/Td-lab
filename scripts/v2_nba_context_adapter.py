"""Adapt existing NBA injury snapshots without assuming provider IDs match."""
from nba_model import timestamp
from scripts.v2_context import Context,validate_context

def adapt(contract, feed, identity_map, now, start):
    if contract.sport!="NBA" or feed.get("status","ok")!="ok":
        raise ValueError("Unavailable NBA injury feed")
    player_id=identity_map.get(contract.participant)
    if not isinstance(player_id,str) or not player_id or list(identity_map.values()).count(player_id)!=1:
        raise ValueError("Unverified or ambiguous identity mapping")
    captured=timestamp(feed["generated_at"])
    matches=[r for r in feed.get("injuries",[]) if r.get("player_id") is not None and str(r["player_id"])==player_id]
    injury="unknown"
    if len(matches)==1:
        status=str(matches[0].get("status","")).strip().upper()
        if status in ("QUESTIONABLE","DOUBTFUL","OUT","INACTIVE","SUSPENDED","DAY-TO-DAY","PROBABLE"):
            injury="uncertain"
        # Snapshot generation is not evidence of original publication.
        # Even ACTIVE/AVAILABLE is not independently confirmed here.
    ctx=Context("NBA",contract.event,contract.participant,"nba_injury_snapshot",captured,captured,injury,"unknown","unknown")
    return validate_context(contract,ctx,now,start,{"nba_injury_snapshot"})
