"""Decide availability refresh scope without inventing report freshness."""
import datetime as dt
import json
from pathlib import Path

def refresh_scope(games, injury, now):
    hours=[]
    for game in games:
        if game.get('status')!='STATUS_SCHEDULED':
            continue
        try:
            delta=(dt.datetime.fromisoformat(game['date'].replace('Z','+00:00'))-now).total_seconds()/3600
        except (KeyError, TypeError, ValueError):
            continue
        if -1<delta<48:
            hours.append(delta)
    if not hours:
        return 'none'
    if min(hours)<24:
        return 'full'
    # The learning ledger captures up to 48 hours before tipoff. Only
    # refresh the injury source on distant slates, with a six-hour buffer
    # ahead of the unchanged twelve-hour simulator freshness gate.
    try:
        age=(now-dt.datetime.fromisoformat(injury['generated_at'].replace('Z','+00:00'))).total_seconds()/3600
    except (KeyError, TypeError, ValueError):
        age=None
    return 'injuries' if injury.get('status')!='ok' or age is None or not 0<=age<6 else 'none'

if __name__=='__main__':
    games=json.loads(Path('data/nba_games.json').read_text()).get('games',[])
    try:
        injury=json.loads(Path('data/nba_injuries.json').read_text())
    except (OSError,ValueError):
        injury={}
    print(refresh_scope(games,injury,dt.datetime.now(dt.timezone.utc)))
