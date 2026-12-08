"""ESPN schedule archive via SportsDataverse; completed regular season labels only."""
import hashlib
import io
import json
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import urlopen, Request
import pandas as pd

URL="https://github.com/sportsdataverse/sportsdataverse-data/releases/download/espn_nba_schedules/nba_schedule_{}.parquet"
EXPECTED={2019:1230,2020:1059,2021:1080,2022:1230,2023:1230,2024:1230,2025:1230,2026:1230}
def main():
    out=Path("research_lab/local");out.mkdir(parents=True,exist_ok=True)
    frames=[]; manifest=[]
    for year,expected in EXPECTED.items():
        url=URL.format(year)
        with urlopen(Request(url,headers={"User-Agent":"PropShopResearch/1.0"}),timeout=90) as response:
            raw=response.read()
        df=pd.read_parquet(io.BytesIO(raw))
        required={"game_id","season","season_type","status_type_completed","game_date","home_id","away_id","home_score","away_score"}
        if not required<=set(df.columns):raise ValueError(f"{year} missing fields {required-set(df.columns)}")
        games=df[(df.season==year)&(df.season_type==2)&df.status_type_completed.eq(True)].copy()
        # ESPN NBA franchise IDs 1–30 verified in the 2019 archive (82 games each).
        franchise_ids=set(range(1,31))
        eligible=pd.to_numeric(games.home_id,errors="coerce").isin(franchise_ids)&pd.to_numeric(games.away_id,errors="coerce").isin(franchise_ids)
        excluded=games.loc[~eligible,["game_id","home_id","away_id","home_display_name","away_display_name","notes_headline"]]
        print("NON_FRANCHISE_ROWS:",excluded.to_json(orient="records"),flush=True)
        games=games.loc[eligible].copy()
        # NBA Cup final is an extra game; group play and knockout rounds before final count.
        headline=games.notes_headline.fillna('').str.strip()
        cup_final=headline.str.contains(r'^(?:NBA (?:In-Season Tournament|Cup)|Emirates NBA Cup)\s*[-–:]?\s*(?:Championship|Final)(?:\s+Game)?
        if games.game_id.duplicated().any():raise ValueError(f"{year} duplicate game IDs")
        valid=games[["game_id","game_date","home_id","away_id","home_score","away_score"]].notna().all(axis=1)&(games.home_id!=games.away_id)&(games.home_score>0)&(games.away_score>0)&(games.home_score!=games.away_score)
        if not valid.all():raise ValueError(f"{year} invalid completed game rows")
        if len(games)!=expected:
            teams=pd.concat([games.home_id,games.away_id]).value_counts()
            print(json.dumps({"season":year,"expected":expected,"observed":len(games),"team_counts":{str(k):int(v) for k,v in teams.items()},"columns":list(games.columns)},default=str),flush=True)
            suspects=teams[teams>82].index
            fields=[c for c in ["game_id","game_date","home_id","away_id","home_score","away_score","season_type","season_slug","status_type_name","notes_headline","neutral_site"] if c in games]
            duplicate=games.duplicated(["game_date","home_id","away_id"],keep=False)
            odd=games[duplicate|games.home_id.isin(suspects)|games.away_id.isin(suspects)]
            print("DUPLICATE MATCHUP/DATE:",games.loc[duplicate,fields].to_json(orient="records",date_format="iso"),flush=True)
            if len(odd)>0:print("SUSPECT TEAM GAMES:",odd[fields].to_json(orient="records",date_format="iso"),flush=True)
            raise ValueError(f"{year} unexpected regular season coverage {len(games)} vs {expected}")
        cols=["game_id","season","game_date","home_id","away_id","home_score","away_score"]
        frames.append(games[cols].rename(columns={"home_id":"home_team","away_id":"away_team"}))
        manifest.append({"season_end":year,"games":len(games),"expected":expected,"excluded_non_franchise":len(excluded),"excluded_cup_finals":len(finals),"url":url,"sha256":hashlib.sha256(raw).hexdigest()})
    data=pd.concat(frames,ignore_index=True)
    if data.game_id.duplicated().any():raise ValueError("Duplicate cross-season game IDs")
    data["game_date"]=pd.to_datetime(data.game_date).dt.strftime("%Y-%m-%d")
    data.sort_values(["game_date","game_id"]).to_parquet(out/"nba_games.parquet",index=False)
    report={"source":"SportsDataverse ESPN NBA schedule release","retrieved_at":datetime.now(timezone.utc).isoformat(),"games":len(data),"seasons":manifest,"limitations":["Retrospective scores only; no historical injury or odds snapshots","Earlier calendar dates are provisional research chronology, not certified publication timestamps","Neutral-site effects not yet modeled"]}
    (out/"nba_manifest.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__":main()
,case=False,regex=True)
        finals=games.loc[cup_final,['game_id','notes_headline','home_id','away_id']]
        print('CUP_FINAL_ROWS:',finals.to_json(orient='records'),flush=True)
        if len(finals)!=(1 if year>=2024 else 0):raise ValueError(f'{year} unexpected Cup final count {len(finals)}')
        games=games.loc[~cup_final].copy()
        if games.game_id.duplicated().any():raise ValueError(f"{year} duplicate game IDs")
        valid=games[["game_id","game_date","home_id","away_id","home_score","away_score"]].notna().all(axis=1)&(games.home_id!=games.away_id)&(games.home_score>0)&(games.away_score>0)&(games.home_score!=games.away_score)
        if not valid.all():raise ValueError(f"{year} invalid completed game rows")
        if len(games)!=expected:
            teams=pd.concat([games.home_id,games.away_id]).value_counts()
            print(json.dumps({"season":year,"expected":expected,"observed":len(games),"team_counts":{str(k):int(v) for k,v in teams.items()},"columns":list(games.columns)},default=str),flush=True)
            suspects=teams[teams>82].index
            fields=[c for c in ["game_id","game_date","home_id","away_id","home_score","away_score","season_type","season_slug","status_type_name","notes_headline","neutral_site"] if c in games]
            duplicate=games.duplicated(["game_date","home_id","away_id"],keep=False)
            odd=games[duplicate|games.home_id.isin(suspects)|games.away_id.isin(suspects)]
            print("DUPLICATE MATCHUP/DATE:",games.loc[duplicate,fields].to_json(orient="records",date_format="iso"),flush=True)
            if len(odd)>0:print("SUSPECT TEAM GAMES:",odd[fields].to_json(orient="records",date_format="iso"),flush=True)
            raise ValueError(f"{year} unexpected regular season coverage {len(games)} vs {expected}")
        cols=["game_id","season","game_date","home_id","away_id","home_score","away_score"]
        frames.append(games[cols].rename(columns={"home_id":"home_team","away_id":"away_team"}))
        manifest.append({"season_end":year,"games":len(games),"expected":expected,"excluded_non_franchise":len(excluded),"url":url,"sha256":hashlib.sha256(raw).hexdigest()})
    data=pd.concat(frames,ignore_index=True)
    if data.game_id.duplicated().any():raise ValueError("Duplicate cross-season game IDs")
    data["game_date"]=pd.to_datetime(data.game_date).dt.strftime("%Y-%m-%d")
    data.sort_values(["game_date","game_id"]).to_parquet(out/"nba_games.parquet",index=False)
    report={"source":"SportsDataverse ESPN NBA schedule release","retrieved_at":datetime.now(timezone.utc).isoformat(),"games":len(data),"seasons":manifest,"limitations":["Retrospective scores only; no historical injury or odds snapshots","Earlier calendar dates are provisional research chronology, not certified publication timestamps","Neutral-site effects not yet modeled"]}
    (out/"nba_manifest.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__":main()
