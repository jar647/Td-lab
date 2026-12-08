"""Exploratory walk-forward EPA residual model; no target play or market inputs."""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from nfl_score_model import fit,predict
from research_lab.rolling_baseline import benchmark,summarize

URL="https://github.com/nflverse/nflverse-data/releases/download/pbp/play_by_play_{}.parquet"
def load_plays(seasons):
    frames=[]
    for season in seasons:
        plays=pd.read_parquet(URL.format(season),columns=["game_id","posteam","defteam","play_type","epa"])
        plays=plays[plays.play_type.isin(["run","pass"])].dropna(subset=["epa","posteam","defteam"])
        plays=plays[np.isfinite(plays.epa)]
        for side,team in (("off","posteam"),("def","defteam")):
            agg=plays.groupby(["game_id",team]).epa.agg(["sum","count"]).reset_index().rename(columns={team:"team"})
            agg["side"]=side
            frames.append(agg)
    return pd.concat(frames,ignore_index=True)

def main():
    out=Path("research_lab/local")
    games=pd.read_parquet(out/"nfl_games.parquet")
    games["week"]=games.game_id.str.extract(r"^\d{4}_(\d{2})_")[0].astype(int)
    baseline=benchmark(games,"gameday").set_index("game_id")
    pbp=load_plays(sorted(games.season.unique()))
    pbp=pbp.merge(games[["game_id","season","week","gameday"]],on="game_id",validate="many_to_one")
    if pbp.game_id.nunique()<.98*len(games): raise ValueError("Insufficient game coverage")
    rows={"control":[],"epa":[]}
    learned=[]
    for (season,week),group in games.groupby(["season","week"]):
        if season<2017: continue
        cutoff=group.gameday.min()
        eligible=games[games.gameday<cutoff]
        model=fit(eligible,int(season),int(week),use_qb=True)
        past=pbp[(pbp.gameday<cutoff)&(((pbp.season==season)&(pbp.week<week))|(pbp.season==season-1))].copy()
        if past.empty: continue
        # Prior-season plays downweighted. Positive defensive EPA allowed is worse defense.
        past["weight"]=np.where(past.season==season,1.,.25)
        past["ws"]=past["sum"]*past.weight
        past["wn"]=past["count"]*past.weight
        league=past.ws.sum()/past.wn.sum()
        totals=past.groupby(["side","team"])[["ws","wn"]].sum()
        def rate(side,team):
            if (side,team) not in totals.index:return 0.
            t=totals.loc[(side,team)]
            return (t.ws+200*league)/(t.wn+200)-league
        prior=[r for r in learned if r[0]<cutoff and (r[1]<season or (r[1]==season and r[2]<week))]
        beta=np.zeros(2)
        if len(prior)>=400:
            x=np.array([r[3] for r in prior]); y=np.array([r[4] for r in prior])
            beta=np.linalg.solve(x.T@x+10*np.eye(2),x.T@y)
        for r in group.itertuples(index=False):
            if r.game_id not in baseline.index or not {r.home_team,r.away_team}<=model["offense"].keys():continue
            h,a=predict(model,r.home_team,r.away_team,neutral=str(r.location).lower()=="neutral")
            features=np.array([[rate("off",r.home_team),rate("def",r.away_team)],[rate("off",r.away_team),rate("def",r.home_team)]])
            adjustment=np.clip(features@beta,-5,5)
            for name,(ph,pa) in (("control",(h,a)),("epa",(max(0,h+adjustment[0]),max(0,a+adjustment[1])))):
                b=baseline.loc[r.game_id]
                rows[name].append(dict(game_id=r.game_id,season=int(season),margin_error=ph-pa-r.home_score+r.away_score,total_error=ph+pa-r.home_score-r.away_score,home_error=ph-r.home_score,away_error=pa-r.away_score,market_margin_error=b.market_margin_error,market_total_error=b.market_total_error))
            learned.extend([(r.gameday,season,week,features[0],r.home_score-h),(r.gameday,season,week,features[1],r.away_score-a)])
    frames={k:pd.DataFrame(v) for k,v in rows.items()}
    report={"kind":"prior-play EPA residual ablation","pbp_games":int(pbp.game_id.nunique()),"models":{k:summarize(v) for k,v in frames.items()},"by_season":{k:{str(s):summarize(g) for s,g in v.groupby("season")} for k,v in frames.items()},"limitations":["Retrospective EPA values, not vintage-certified","Last observed QB only","Exploratory historical seasons; not independent holdout","No target realized weather or odds inputs"]}
    (out/"nfl_epa_replay.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__":main()
