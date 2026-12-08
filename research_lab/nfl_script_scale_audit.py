"""Scale and reproducibility audit of frozen shared NFL game/workload trials."""
import json
import time
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.nfl_generative_drive_replay import VALUES,COLS
from research_lab.nfl_script_replay import pools,simulate
from research_lab.nfl_player_workload_bridge import build_evidence,allocate
from research_lab.nfl_drive_scoring_audit import norm

def main():
    root=Path("research_lab/local")
    p=pd.read_parquet(root/"nfl_drive_outcomes.parquet");p.gameday=pd.to_datetime(p.gameday)
    reg_points=p.reg_nonoffensive_points+sum(int(v)*p["reg_n"+str(v)] for v in VALUES)
    r=p.assign(reg_points=reg_points).pivot(index="game_id",columns="side",values="reg_points")
    non_ot=set(r.index[r.home.ne(r.away)])
    p=p.drop(columns=["drives","nonoffensive_points",*COLS]).rename(columns={"reg_"+k:k for k in ["drives","nonoffensive_points",*COLS]})
    t=pd.read_parquet(root/"nfl_drive_templates.parquet");t.gameday=pd.to_datetime(t.gameday)
    players=pd.read_parquet(root/"nfl_player_archive.parquet");players.gameday=pd.to_datetime(players.gameday);players.player_id=players.player_id.astype(str)
    g=pd.read_parquet(root/"nfl_games.parquet");g.gameday=pd.to_datetime(g.gameday)
    f=pd.read_parquet(root/"nfl_qb_forecasts.parquet").merge(g[["game_id","gameday","home_team","away_team"]],on="game_id",validate="one_to_one")
    # Select pregame fixtures from three seasons, not by observed outcome.
    chosen=[]
    for season in (2018,2022,2025):
        a=f[(f.season==season)&(f.week==12)].sort_values("game_id")
        if a.empty:raise ValueError("Missing scale fixture")
        chosen.append(a.iloc[0])
    reports=[]
    for game in chosen:
        season=int(game.season);week=int(game.week)
        cutoff=f[(f.season==season)&(f.week==week)].gameday.min()
        def prior(x):return x[(x.gameday<cutoff)&(((x.season==season)&(x.week<week))|(x.season==season-1))].copy()
        reg=prior(p);templates=prior(t);prior_players=prior(players)
        if game.game_id in set(reg.game_id)|set(templates.game_id)|set(prior_players.game_id):raise ValueError("Target leakage")
        reg["w"]=np.where(reg.season==season,1.,.25);templates["current_season"]=templates.season==season
        table=pools(templates)
        h=reg[reg.side=="home"][["game_id","drives","nonoffensive_points","w"]].rename(columns={"drives":"home_drives","nonoffensive_points":"home_non"})
        a=reg[reg.side=="away"][["game_id","drives","nonoffensive_points"]].rename(columns={"drives":"away_drives","nonoffensive_points":"away_non"})
        paired=h.merge(a,on="game_id",validate="one_to_one")
        home,away=norm(game.home_team),norm(game.away_team)
        args=(reg,paired,table,home,away,np.array([game.pred_home,game.pred_away]),season)
        start=time.perf_counter()
        final,regscore,neutral,script=simulate(*args,n=100000,seed=6472026)
        seconds=time.perf_counter()-start
        again=simulate(*args,n=100000,seed=6472026)
        if not all(np.array_equal(x,y) for x,y in zip((final,regscore,neutral,script),again)):raise ValueError("100k replay not reproducible")
        if final.shape!=(100000,2) or script.shape!=(100000,2,2) or (script<0).any() or (final<regscore).any():raise ValueError("Invalid full scale trials")
        changed=(final!=regscore).any(axis=1)
        if np.any(changed&(regscore[:,0]!=regscore[:,1])):raise ValueError("Overtime added to non-tied regulation score")
        small=simulate(*args,n=1000,seed=6472026)
        independent=simulate(*args,n=100000,seed=6472027)
        def metrics(d):
            score,_,_,work=d
            margin=score[:,0]-score[:,1];total=score.sum(axis=1)
            return {"home_mean":float(score[:,0].mean()),"away_mean":float(score[:,1].mean()),"home_win":float((margin>0).mean()),"tie":float((margin==0).mean()),"home_cover_3_5":float((margin>3.5).mean()),"over_45_5":float((total>45.5).mean()),"home_over_21_5":float((score[:,0]>21.5).mean()),"away_over_21_5":float((score[:,1]>21.5).mean()),"team_run_means":work[:,:,0].mean(axis=0).tolist(),"team_pass_type_means":work[:,:,1].mean(axis=0).tolist()}
        large=metrics((final,regscore,neutral,script));other=metrics(independent)
        differences={k:abs(large[k]-other[k]) for k in ("home_win","tie","home_cover_3_5","over_45_5","home_over_21_5","away_over_21_5")}
        if max(differences.values())>.02:raise ValueError("Unexpected 100k cross-seed instability")
        details=[]
        for i,team in enumerate((home,away)):
            ev=build_evidence(prior_players[prior_players.game_id.isin(non_ot)],templates[templates.game_id.isin(non_ot)],team)
            if ev is None:raise ValueError("Missing historical player allocation evidence")
            alloc=allocate(script[:,i,:],ev)
            if (alloc["attempts"].sum(axis=1)>script[:,i,1]).any() or (alloc["carries"].sum(axis=1)>script[:,i,0]).any() or (alloc["targets"].sum(axis=1)>alloc["attempts"].sum(axis=1)).any() or (alloc["receptions"]>alloc["targets"]).any():raise ValueError("Full scale player allocation conservation")
            details.append({"team":team,"supported_players":len(ev["ids"]),"attempts":float(alloc["attempts"].sum(axis=1).mean()),"carries":float(alloc["carries"].sum(axis=1).mean()),"targets":float(alloc["targets"].sum(axis=1).mean()),"receptions":float(alloc["receptions"].sum(axis=1).mean())})
        reports.append({"game":game.game_id,"season":season,"simulation_seconds":seconds,"1000":metrics(small),"100000":large,"cross_seed_probability_difference":differences,"player_workload":details})
    report={"fixtures":reports,"status":"PASSED","limitations":["Technical scale and reproducibility audit, not historical accuracy validation","Regulation team/player workload only; overtime contributes score, not player workloads","No yardage or TD player allocation; no live production wiring"]}
    (root/"nfl_script_scale_audit.json").write_text(json.dumps(report,indent=2));print(json.dumps(report,indent=2))
if __name__=="__main__":main()
