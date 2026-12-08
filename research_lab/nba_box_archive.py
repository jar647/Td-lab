"""Archive ingestion and structural coverage audit; not yet a possession-model adapter."""
import hashlib
import io
import json
from pathlib import Path
from urllib.request import urlopen,Request
import pandas as pd

BASE="https://github.com/sportsdataverse/sportsdataverse-data/releases/download/"
def main():
    out=Path("research_lab/local")
    games=pd.read_parquet(out/"nba_games.parquet")
    report=[]
    for kind,tag in [("team","espn_nba_team_boxscores"),("player","espn_nba_player_boxscores")]:
        frames=[]
        for season,season_games in games.groupby("season"):
            url=f"{BASE}{tag}/{kind}_box_{season}.parquet"
            with urlopen(Request(url,headers={"User-Agent":"PropShopResearch/1.0"}),timeout=90) as response:
                raw=response.read()
            df=pd.read_parquet(io.BytesIO(raw))
            if not {"game_id","team_id"}<=set(df.columns):raise ValueError(f"{kind} {season} missing keys: {list(df.columns)}")
            df["game_id"]=pd.to_numeric(df.game_id,errors="raise").astype("int64")
            df["team_id"]=pd.to_numeric(df.team_id,errors="raise").astype("int64")
            valid=pd.concat([season_games[["game_id","home_team"]].rename(columns={"home_team":"team_id"}),season_games[["game_id","away_team"]].rename(columns={"away_team":"team_id"})],ignore_index=True).astype("int64")
            df=df.merge(valid,on=["game_id","team_id"],how="inner",validate="many_to_one")
            counts=df.groupby(["game_id","team_id"]).size()
            if kind=="team":covered=counts[counts==1]
            else:
                if "athlete_id" not in df:raise ValueError(f"Player ID missing: {list(df.columns)}")
                if df.duplicated(["game_id","team_id","athlete_id"]).any():raise ValueError(f"{season} duplicate player rows")
                covered=counts[counts>=8]
            coverage=len(covered)/len(valid)
            item={"kind":kind,"season":int(season),"rows":len(df),"expected_team_games":len(valid),"covered_team_games":len(covered),"coverage":coverage,"columns":list(df.columns),"sha256":hashlib.sha256(raw).hexdigest(),"url":url}
            report.append(item)
            print(json.dumps(item),flush=True)
            if coverage<.98:raise ValueError(f"{kind} {season} coverage {coverage:.3%} below 98%")
            frames.append(df)
        pd.concat(frames,ignore_index=True).to_parquet(out/f"nba_{kind}_box_archive.parquet",index=False)
    (out/"nba_box_archive_manifest.json").write_text(json.dumps({"seasons":report,"limitations":["Coverage checks row structure only, not statistical values, active minutes, points reconciliation, historical roster or injury availability","Historical outcomes are labels and prior-game data only"]},indent=2))
if __name__=="__main__":main()
