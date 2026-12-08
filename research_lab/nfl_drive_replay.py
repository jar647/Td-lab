"""Drive-count research with score-per-drive proxy (includes nonoffensive points)."""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from nfl_score_model import fit,predict
from research_lab.rolling_baseline import benchmark,summarize
from research_lab.nfl_epa_replay import URL

def load_drives(games):
    frames=[]
    for season in sorted(games.season.unique()):
        p=pd.read_parquet(URL.format(season),columns=["game_id","posteam","defteam","play_type","fixed_drive"])
        p=p[p.play_type.isin(["run","pass"])].dropna(subset=["posteam","defteam","fixed_drive"])
        a=p.groupby(["game_id","posteam"]).fixed_drive.nunique().rename("drives").reset_index().rename(columns={"posteam":"team"})
        frames.append(a)
    d=pd.concat(frames,ignore_index=True)
    # Normalize historical franchise abbreviations only on the join keys.
    aliases={"OAK":"LV","SD":"LAC","STL":"LA","LAR":"LA","JAC":"JAX","WSH":"WAS"}
    d["join_team"]=d.team.replace(aliases)
    if d.duplicated(["game_id","join_team"]).any():raise ValueError("Ambiguous drive team aliases")
    home=games[["game_id","season","week","gameday","home_team","home_score","away_team","away_score"]].rename(columns={"home_team":"team","home_score":"points","away_team":"opp","away_score":"allowed"})
    away=games[["game_id","season","week","gameday","away_team","away_score","home_team","home_score"]].rename(columns={"away_team":"team","away_score":"points","home_team":"opp","home_score":"allowed"})
    teams=pd.concat([home,away],ignore_index=True)
    teams["join_team"]=teams.team.replace(aliases)
    teams["join_opp"]=teams.opp.replace(aliases)
    keys=d[["game_id","join_team","drives"]]
    teams=teams.merge(keys,on=["game_id","join_team"],how="left",validate="one_to_one")
    teams=teams.merge(keys.rename(columns={"join_team":"join_opp","drives":"opp_drives"}),on=["game_id","join_opp"],how="left",validate="many_to_one")
    valid=teams.drives.between(3,30)&teams.opp_drives.between(3,30)
    coverage=float(valid.mean())
    print("DRIVE COVERAGE:",coverage,"INVALID ROWS:",teams.loc[~valid,["game_id","team","opp","drives","opp_drives"]].to_json(orient="records"),flush=True)
    if coverage<.98:raise ValueError(f"Insufficient drive coverage: {coverage}")
    return teams[valid].copy(),coverage

def main():
    out=Path("research_lab/local")
    games=pd.read_parquet(out/"nfl_games.parquet")
    games["week"]=games.game_id.str.extract(r"^\d{4}_(\d{2})_")[0].astype(int)
    base=benchmark(games,"gameday").set_index("game_id")
    drives,coverage=load_drives(games)
    rows={k:[] for k in ("control","pace","pace_efficiency")}
    learned=[]
    for (season,week),group in games.groupby(["season","week"]):
        if season<2017:continue
        cutoff=group.gameday.min()
        eligible=games[games.gameday<cutoff]
        model=fit(eligible,int(season),int(week),use_qb=True)
        past=drives[(drives.gameday<cutoff)&(((drives.season==season)&(drives.week<week))|(drives.season==season-1))].copy()
        if past.empty:continue
        past["w"]=np.where(past.season==season,1.,.25)
        columns=["drives","opp_drives","points","allowed"]
        for c in columns:past[c]=past[c]*past.w
        sums=past.groupby("team")[columns+["w"]].sum()
        league=past[columns+["w"]].sum()
        pace=league.drives/league.w
        ppd=league.points/league.drives
        def rates(team):
            if team not in sums.index:return pace,pace,ppd,ppd
            t=sums.loc[team]
            return ((t.drives+4*pace)/(t.w+4),(t.opp_drives+4*pace)/(t.w+4),(t.points+4*pace*ppd)/(t.drives+4*pace),(t.allowed+4*pace*ppd)/(t.opp_drives+4*pace))
        prior=[r for r in learned if r[0]<cutoff and (r[1]<season or (r[1]==season and r[2]<week))]
        betas={}
        for k,n in (("pace",1),("pace_efficiency",2)):
            beta=np.zeros(n)
            if len(prior)>=400:
                x=np.array([r[3][:n] for r in prior]);y=np.array([r[4] for r in prior])
                beta=np.linalg.solve(x.T@x+25*np.eye(n),x.T@y)
            betas[k]=beta
        for r in group.itertuples(index=False):
            if r.game_id not in base.index or not {r.home_team,r.away_team}<=model["offense"].keys():continue
            h,a=predict(model,r.home_team,r.away_team,neutral=str(r.location).lower()=="neutral")
            ho,hd,he,hde=rates(r.home_team);ao,ad,ae,ade=rates(r.away_team)
            features=np.array([[((ho+ad)/2-pace)*ppd,((he+ade)/2-ppd)*pace],[((ao+hd)/2-pace)*ppd,((ae+hde)/2-ppd)*pace]])
            predictions={"control":(h,a)}
            for k,beta in betas.items():
                adj=np.clip(features[:,:len(beta)]@beta,-5,5)
                predictions[k]=(max(0,h+adj[0]),max(0,a+adj[1]))
            b=base.loc[r.game_id]
            for name,(ph,pa) in predictions.items():
                rows[name].append(dict(game_id=r.game_id,season=int(season),week=int(week),margin_error=ph-pa-r.home_score+r.away_score,total_error=ph+pa-r.home_score-r.away_score,home_error=ph-r.home_score,away_error=pa-r.away_score,market_margin_error=b.market_margin_error,market_total_error=b.market_total_error))
            learned.extend([(r.gameday,season,week,features[0],r.home_score-h),(r.gameday,season,week,features[1],r.away_score-a)])
    frames={k:pd.DataFrame(v) for k,v in rows.items()}
    report={"kind":"chronological drive pace and scoring-per-drive proxy ablation","drive_team_game_coverage":coverage,"models":{k:summarize(v) for k,v in frames.items()},"by_season":{k:{str(s):summarize(g) for s,g in v.groupby("season")} for k,v in frames.items()},"limitations":["Scrimmage-drive counts, not all possessions","Team scoring per drive includes defense and special teams; not true offensive drive efficiency","Last observed QB proxy","Retrospective exploratory data; no independent holdout"]}
    (out/"nfl_drive_replay.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__":main()
