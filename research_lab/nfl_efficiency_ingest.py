"""Aggregate completed-game play-by-play; never join target-game metrics to forecasts."""
import argparse
import hashlib
import json
from pathlib import Path
from urllib.request import urlretrieve
import pandas as pd

def aggregate(df):
    required={"game_id","posteam","defteam","epa","play_type","qb_kneel","qb_spike"}
    if not required<=set(df): raise ValueError("Unexpected play-by-play schema")
    p=df.loc[df.play_type.isin(["run","pass"]) & df.epa.notna() & df.posteam.notna() & df.defteam.notna() & df.qb_kneel.fillna(0).eq(0) & df.qb_spike.fillna(0).eq(0)].copy()
    if p.empty: raise ValueError("No eligible plays")
    p["success"]=(p.epa>0).astype(int)
    p["pass_play"]=p.play_type.eq("pass").astype(int)
    return p.groupby(["game_id","posteam","defteam"],as_index=False).agg(plays=("epa","size"),epa_sum=("epa","sum"),successful_plays=("success","sum"),pass_plays=("pass_play","sum"))

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--first-season",type=int,default=2016)
    parser.add_argument("--last-season",type=int,default=2025)
    parser.add_argument("--out",default="research_lab/local")
    args=parser.parse_args()
    out=Path(args.out); out.mkdir(parents=True,exist_ok=True)
    parts=[]; manifest=[]
    for season in range(args.first_season,args.last_season+1):
        url=f"https://github.com/nflverse/nflverse-data/releases/download/pbp/play_by_play_{season}.parquet"
        path=out/f"pbp_{season}.parquet"
        urlretrieve(url,path)
        digest=hashlib.sha256(path.read_bytes()).hexdigest()
        df=pd.read_parquet(path,columns=["game_id","posteam","defteam","epa","play_type","qb_kneel","qb_spike"])
        part=aggregate(df); parts.append(part)
        manifest.append({"season":season,"source":url,"sha256":digest,"team_game_rows":len(part)})
        path.unlink()
    result=pd.concat(parts,ignore_index=True)
    if result.duplicated(["game_id","posteam","defteam"]).any(): raise ValueError("Duplicate team-game rows")
    result.to_parquet(out/"nfl_efficiency.parquet",index=False)
    report={"sources":manifest,"team_game_rows":len(result),"limitations":["Retrospective EPA values may reflect later model revisions","Completed-game metrics must be lagged; no target-game play data permitted","Not yet a timestamp-certified pregame feature archive"]}
    (out/"nfl_efficiency_manifest.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__": main()
