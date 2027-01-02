"""Exact NBA research market registry; never changes the provider pull list.

The existing cross-book capture/coverage default remains P/R/A. Expanded
markets are opt-in on an already supplied private snapshot and still need
separate settlement approval, exact fresh two-sided quotes and aligned data.
"""
from scripts.nba_crossbook_coverage_probe import MARKETS as CORE_PROP_MARKETS

MODEL_PROP_MARKETS = {
    "player_points": "points",
    "player_rebounds": "rebounds",
    "player_assists": "assists",
    "player_points_rebounds_assists": "PRA",
    "player_points_rebounds": "Points + Rebounds",
    "player_points_assists": "Points + Assists",
    "player_rebounds_assists": "Rebounds + Assists",
    "player_threes": "threes",
    "player_steals": "steals",
    "player_blocks": "blocks",
    "player_blocks_steals": "Steals + Blocks",
}
SUPPORTED_PROP_MARKETS=tuple(MODEL_PROP_MARKETS)
GAME_MARKETS=('h2h','spreads','totals')
SUPPORTED_NBA_MARKETS=(*GAME_MARKETS,*SUPPORTED_PROP_MARKETS)

def selected_prop_markets(markets=CORE_PROP_MARKETS):
    if (not isinstance(markets,(tuple,list)) or not markets or
        len(markets)>len(SUPPORTED_PROP_MARKETS) or
        any(not isinstance(m,str) or m not in MODEL_PROP_MARKETS for m in markets) or
        len(set(markets))!=len(markets)):
        raise ValueError("Invalid NBA research market selection")
    return tuple(markets)
