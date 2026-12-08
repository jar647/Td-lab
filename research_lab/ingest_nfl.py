"""Download completed NFL games for research labels and market benchmarks.
Not a point-in-time feature dataset. Never use final-game columns as pregame inputs.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
from datetime import datetime, timezone
from urllib.request import Request, urlopen
import pandas as pd

URL = "https://github.com/nflverse/nfldata/raw/master/data/games.csv"

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--out", default="research_lab/local")
    p.add_argument("--first-season", type=int, default=2016)
    p.add_argument("--last-season", type=int, default=2025)
    args=p.parse_args()
    with urlopen(Request(URL, headers={"User-Agent":"PropShopResearch/1.0"}), timeout=90) as response:
        raw=response.read()
    df=pd.read_csv(io.BytesIO(raw))
    required=["game_id","season","game_type","gameday","gametime","home_team","away_team","home_score","away_score","spread_line","total_line"]
    required += ["home_qb_id","away_qb_id","location"]
    if any(c not in df for c in required): raise ValueError("Source schema changed")
    games=df.loc[df.season.between(args.first_season,args.last_season) & df.game_type.eq("REG") & df.home_score.notna() & df.away_score.notna(),required].copy()
    if games.empty or games.game_id.duplicated().any(): raise ValueError("Empty or duplicate game dataset")
    if (games[["home_score","away_score"]]<0).any().any(): raise ValueError("Invalid final scores")
    # nflverse spread_line is positive when the home side is favored.
    games["closing_home_spread"]=-games.pop("spread_line")
    games=games.rename(columns={"total_line":"closing_total"})
    games=games.sort_values(["gameday","gametime","game_id"])
    out=Path(args.out); out.mkdir(parents=True,exist_ok=True)
    games.to_parquet(out/"nfl_games.parquet",index=False)
    manifest={"source":URL,"sha256":hashlib.sha256(raw).hexdigest(),"retrieved_at":datetime.now(timezone.utc).isoformat(),"games":len(games),"first_season":args.first_season,"last_season":args.last_season,"historical_qb_pair_coverage":int(games[["home_qb_id","away_qb_id"]].notna().all(axis=1).sum()),"closing_spread_coverage":int(games.closing_home_spread.notna().sum()),"closing_total_coverage":int(games.closing_total.notna().sum()),"limitations":["Retrospective source, no historical publication timestamps; realized QB identities permitted only in completed training games, never target fixtures","Market capture time and sportsbook identity unavailable; closing-line designation requires source verification","Game date/time must be independently validated before point-in-time feature joins"]}
    (out/"nfl_manifest.json").write_text(json.dumps(manifest,indent=2))
    print(json.dumps(manifest,indent=2))

if __name__=="__main__": main()
