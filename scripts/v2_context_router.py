"""Research-only context routing; no provider calls or external transmission."""
from scripts.v2_identity import build_map
from scripts.v2_nba_context_adapter import adapt as nba
from scripts.v2_nfl_context_adapter import adapt as nfl

def context_router(records, feeds, starts, now, allowed_sources):
    records=tuple(records)
    maps={(sport,kind):build_map(records,sport,kind,now,allowed_sources)
          for sport in ("NBA","NFL") for kind in ("player","event")}
    def context_for(contract):
        sport=contract.sport
        if sport not in ("NBA","NFL"):
            raise ValueError("Unsupported sport")
        start=starts[(sport,contract.event)]
        players=maps[(sport,"player")]
        events=maps[(sport,"event")]
        if contract.event not in events:
            raise ValueError("Unverified event")
        if contract.market in ("h2h","spreads","totals"):
            # No verified team-context adapter yet. Do not send player context.
            raise ValueError("Game context not verified")
        if sport=="NBA":
            return nba(contract,feeds[sport],players,now,start)
        return nfl(contract,feeds[sport],players,events,now,start)
    return context_for
