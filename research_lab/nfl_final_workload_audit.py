"""Check workload nonregression for the exact archived total-residual candidate."""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.nfl_generative_drive_replay import COLS,VALUES
from research_lab.nfl_script_replay import pools,simulate
from research_lab.nfl_regulation_anchor_replay import regulation_adjustment
from research_lab.nfl_player_workload_bridge import build_evidence,allocate
from research_lab.nfl_drive_scoring_audit import norm
from research_lab.nfl_joint_score_replay import scores
from research_lab.nba_paired_uncertainty import delta

def main():
    root=Path("research_lab/local")
    templates=pd.read_parquet(root/"nfl_drive_templates.parquet");templates.gameday=pd.to_datetime(templates.gameday)
    p=pd.read_parquet(root/"nfl_drive_outcomes.parquet");p.gameday=pd.to_datetime(p.gameday)
    reg_points=p.reg_nonoffensive_points+sum(int(v)*p["reg_n"+str(v)] for v in VALUES)
    r=p.assign(reg_points=reg_points).pivot(index="game_id",columns="side",values="reg_points")
    non_ot=set(r.index[r.home.ne(r.away)])
    p["ot_points"]=p.nonoffensive_points-p.reg_nonoffensive_points+sum(int(v)*(p["n"+str(v)]-p["reg_n"+str(v)]) for v in VALUES)
    p=p.drop(columns=["drives","nonoffensive_points",*COLS]).rename(columns={"reg_"+k:k for k in ["drives","nonoffensive_points",*COLS]})
    players=pd.read_parquet(root/"nfl_player_archive.parquet")
    players["gameday"]=pd.to_datetime(players.gameday);players["player_id"]=players.player_id.astype(str)
    g=pd.read_parquet(root/"nfl_games.parquet");g.gameday=pd.to_datetime(g.gameday)
    f=pd.read_parquet(root/"nfl_qb_forecasts.parquet").merge(g[["game_id","gameday","home_team","away_team","home_score","away_score"]],on="game_id",validate="one_to_one")
    archived=json.loads((root/"nfl_script_replay.json").read_text())
    original=archived["player_rows"]
    old={(r["game"],r["team"],str(r["player"]),r["market"]):r for r in original}
    if len(old)!=len(original):raise ValueError("Duplicate archived player observations")
    corrected=json.loads((root/"nfl_total_residual_replay.json").read_text())["rows"]
    fixed={r["game_id"]:r for r in corrected}
    if len(fixed)!=len(corrected):raise ValueError("Duplicate corrected game forecasts")
    observed=templates.groupby(["game_id","team"])[["run_plays","pass_plays"]].sum()
    base={r["game_id"]:r for r in archived["rows"]}
    if set(base)!=set(fixed):raise ValueError("Game sample mismatch")
    team_rows=[];player_rows=[];reproduced=0
    for (season,week),batch in f.groupby(["season","week"],sort=True):
        cutoff=batch.gameday.min()
        def prior(x):return x[(x.gameday<cutoff)&(((x.season==season)&(x.week<week))|(x.season==season-1))].copy()
        reg=prior(p);t=prior(templates)
        if set(reg.game_id)&set(batch.game_id) or set(t.game_id)&set(batch.game_id):raise ValueError("Target leakage")
        if reg.game_id.nunique()<100 or len(t)<2000:continue
        reg["w"]=np.where(reg.season==season,1.,.25);t["current_season"]=t.season==season
        table=pools(t);ot=regulation_adjustment(reg,season)
        earlier=prior(players)
        earlier=earlier[earlier.game_id.isin(non_ot)]
        earlier_drives=t[t.game_id.isin(non_ot)]
        ev={team:build_evidence(earlier,earlier_drives,team) for team in reg.team.unique()}
        h=reg[reg.side=="home"][["game_id","drives","nonoffensive_points","w"]].rename(columns={"drives":"home_drives","nonoffensive_points":"home_non"})
        a=reg[reg.side=="away"][["game_id","drives","nonoffensive_points"]].rename(columns={"drives":"away_drives","nonoffensive_points":"away_non"})
        paired=h.merge(a,on="game_id",validate="one_to_one")
        for row in batch.itertuples(index=False):
            if row.game_id not in fixed:continue
            candidate=fixed[row.game_id]
            if (candidate["season"],candidate["week"])!=(season,week):raise ValueError("Candidate identity mismatch")
            shift=float(candidate["total_shift"])
            if not np.isfinite(shift) or abs(shift)>3:raise ValueError("Invalid archived pregame adjustment")
            home,away=norm(row.home_team),norm(row.away_team)
            center=np.array([row.pred_home,row.pred_away])-ot+shift/2
            final,_,_,script=simulate(reg,paired,table,home,away,center,int(season))
            actual_score=np.array([row.home_score,row.away_score])
            m=scores(final,actual_score,None,np.random.default_rng(647))
            if any(abs(m[k]-candidate["score"][k])>1e-9 for k in m):raise ValueError("Frozen score trial replay mismatch")
            reproduced+=1
            actual=np.array([observed.loc[(row.game_id,team)].to_numpy(float) for team in (home,away)])
            e=script.mean(axis=0)-actual
            team_rows.append({"game":row.game_id,"season":int(season),"week":int(week),"control_run_mae":base[row.game_id]["script"]["run_mae"],"candidate_run_mae":float(abs(e[:,0]).mean()),"control_pass_mae":base[row.game_id]["script"]["pass_mae"],"candidate_pass_mae":float(abs(e[:,1]).mean()),"control_plays_mae":base[row.game_id]["script"]["plays_mae"],"candidate_plays_mae":float(abs(e.sum(axis=1)).mean())})
            if row.game_id not in non_ot:continue
            actual_players=players[players.game_id==row.game_id]
            for i,team in enumerate((home,away)):
                evidence=ev.get(team)
                if evidence is None:continue
                counts=allocate(script[:,i,:],evidence)
                indexed=actual_players[actual_players.team==team].set_index("player_id")
                for j,pid in enumerate(evidence["ids"]):
                    if pid not in indexed.index:continue
                    r=indexed.loc[pid]
                    markets=("attempts","carries") if r.position=="QB" else ("carries","targets","receptions") if r.position in ("RB","WR","TE") else ()
                    for k in markets:
                        key=(row.game_id,team,pid,k)
                        if key not in old:raise ValueError("Player cohort mismatch")
                        player_rows.append({"game":row.game_id,"team":team,"player":pid,"market":k,"season":int(season),"neutral":old[key]["control"],"control":old[key]["script"],"candidate":float(counts[k][:,j].mean()-int(r[k]))})
    if reproduced!=len(fixed) or len(player_rows)!=len(original):raise ValueError("Incomplete identical cohort")
    if len({(r["game"],r["team"],r["player"],r["market"]) for r in player_rows})!=len(original):raise ValueError("Duplicate player replay")
    summary={"games":reproduced,"player_observations":len(player_rows),"team":{},"player":{}}
    for k in ("run_mae","pass_mae","plays_mae"):
        summary["team"][k]=delta(team_rows,"game","control_"+k,"candidate_"+k)
    for k in ("attempts","carries","targets","receptions"):
        a=[r for r in player_rows if r["market"]==k]
        summary["player"][k]={"neutral_mae":float(np.mean([abs(r["neutral"]) for r in a])),"previous_script_mae":float(np.mean([abs(r["control"]) for r in a])),"corrected_mae":float(np.mean([abs(r["candidate"]) for r in a])),"versus_previous":delta(a,"game","control","candidate"),"versus_neutral":delta(a,"game","neutral","candidate")}
    summary["limitations"]=["Reuses frozen historical adjustments and matching participant cohort; not prospective validation","Historical score forecasts reproduced before grading workload","Regulation player workload only; no yardage or touchdowns yet","Statistical regression review required before promotion"]
    (root/"nfl_final_workload_audit.json").write_text(json.dumps(summary,indent=2))
    print(json.dumps(summary,indent=2))
if __name__=="__main__":main()
