"""Research-only context routing; no provider calls or external transmission."""
from scripts.v2_identity import build_map
from scripts.v2_nba_context_adapter import adapt as nba
from scripts.v2_nfl_context_adapter import adapt as nfl

from scripts.v2_nba_game_context import adapt as nba_game
from scripts.v2_nfl_game_context import adapt as nfl_game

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
            if sport=="NBA" and "NBA_GAME" in feeds:
                return nba_game(contract,feeds["NBA_GAME"],events,now,start)
            if sport=="NFL" and "NFL_GAME" in feeds:
                data=feeds["NFL_GAME"]
                return nfl_game(contract,data["teams"],events,data["fixtures"][events[contract.event]],now,start)
            raise ValueError("Game context not verified")
        if sport=="NBA":
            return nba(contract,feeds[sport],players,now,start)
        return nfl(contract,feeds[sport],players,events,now,start)
    return context_for
