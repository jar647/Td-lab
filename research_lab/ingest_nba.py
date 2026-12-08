"""Retrospective NBA final score labels, not timestamped pregame features."""
import argparse
import hashlib
import json
import time
from datetime import datetime, timezone
from pathlib import Path
import pandas as pd
from nba_api.stats.endpoints import leaguegamefinder

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--out", default="research_lab/local")
    p.add_argument("--first-season", type=int, default=2018)
    p.add_argument("--last-season", type=int, default=2025)
    args=p.parse_args()
    out=Path(args.out); out.mkdir(parents=True,exist_ok=True)
    games=[]; sources=[]
    for year in range(args.first_season,args.last_season+1):
        season=f"{year}-{(year+1)%100:02d}"
        response=leaguegamefinder.LeagueGameFinder(league_id_nullable="00",season_nullable=season,season_type_nullable="Regular Season",timeout=90)
        raw=response.get_json().encode()
        df=response.get_data_frames()[0]
        required={"GAME_ID","GAME_DATE","TEAM_ID","TEAM_ABBREVIATION","MATCHUP","PTS"}
        if not required.issubset(df.columns): raise ValueError("Source schema changed")
        if df.empty: raise ValueError(f"No games for {season}")
        if df.duplicated(["GAME_ID","TEAM_ID"]).any(): raise ValueError("Duplicate team-game rows")
        for gid,pair in df.groupby("GAME_ID"):
            h=pair[pair.MATCHUP.str.contains(" vs. ",regex=False,na=False)]
            a=pair[pair.MATCHUP.str.contains(" @ ",regex=False,na=False)]
            if len(pair)!=2 or len(h)!=1 or len(a)!=1: raise ValueError(f"Unpaired game {gid}")
            h,a=h.iloc[0],a.iloc[0]
            if h.GAME_DATE!=a.GAME_DATE or h.TEAM_ID==a.TEAM_ID or pd.isna(h.PTS) or pd.isna(a.PTS) or min(h.PTS,a.PTS)<0 or h.PTS==a.PTS: raise ValueError(f"Invalid final game {gid}")
            games.append(dict(game_id=str(gid),season=season,game_date=h.GAME_DATE,home_team=h.TEAM_ABBREVIATION,away_team=a.TEAM_ABBREVIATION,home_score=int(h.PTS),away_score=int(a.PTS)))
        sources.append(dict(season=season,sha256=hashlib.sha256(raw).hexdigest(),team_rows=len(df)))
        time.sleep(2)
    frame=pd.DataFrame(games)
    if frame.empty or frame.game_id.duplicated().any(): raise ValueError("Empty or duplicate games")
    frame.sort_values(["game_date","game_id"]).to_parquet(out/"nba_games.parquet",index=False)
    manifest=dict(source="NBA Stats LeagueGameFinder via nba_api",retrieved_at=datetime.now(timezone.utc).isoformat(),games=len(frame),seasons=sources,limitations=["Date only; no verified tipoff or completion timestamp","No historical injury, lineup or odds snapshots","Retrospective labels only; use strictly earlier dates for provisional research features"])
    (out/"nba_manifest.json").write_text(json.dumps(manifest,indent=2))
    print(json.dumps(manifest,indent=2))
if __name__=="__main__": main()
