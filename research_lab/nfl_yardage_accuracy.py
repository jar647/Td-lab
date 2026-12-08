"""Paired yardage accuracy replay on the existing disjoint 300-game prop sample."""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.nfl_generative_drive_replay import COLS,VALUES
from research_lab.nfl_script_replay import pools,simulate
from research_lab.nfl_regulation_anchor_replay import regulation_adjustment
from research_lab.nfl_player_workload_bridge import build_evidence,allocate
from research_lab.nfl_yardage_bridge import efficiency_evidence,allocate_yards
from research_lab.nfl_drive_scoring_audit import norm
from research_lab.nfl_joint_score_replay import scores
from research_lab.nba_paired_uncertainty import delta,probability_delta

FIELDS={"passYards":"passing_yards","rushYards":"rushing_yards","recYards":"receiving_yards","rushRecYards":"rush_rec_yards","receptions":"receptions"}

def main():
    root=Path("research_lab/local")
    t=pd.read_parquet(root/"nfl_drive_templates.parquet");t.gameday=pd.to_datetime(t.gameday)
    p=pd.read_parquet(root/"nfl_drive_outcomes.parquet");p.gameday=pd.to_datetime(p.gameday)
    reg_points=p.reg_nonoffensive_points+sum(int(v)*p["reg_n"+str(v)] for v in VALUES)
    r=p.assign(reg_points=reg_points).pivot(index="game_id",columns="side",values="reg_points")
    non_ot=set(r.index[r.home.ne(r.away)])
    p["ot_points"]=p.nonoffensive_points-p.reg_nonoffensive_points+sum(int(v)*(p["n"+str(v)]-p["reg_n"+str(v)]) for v in VALUES)
    p=p.drop(columns=["drives","nonoffensive_points",*COLS]).rename(columns={"reg_"+k:k for k in ["drives","nonoffensive_points",*COLS]})
    players=pd.read_parquet(root/"nfl_player_archive.parquet")
    players.gameday=pd.to_datetime(players.gameday);players.player_id=players.player_id.astype(str)
    g=pd.read_parquet(root/"nfl_games.parquet");g.gameday=pd.to_datetime(g.gameday)
    f=pd.read_parquet(root/"nfl_qb_forecasts.parquet").merge(g[["game_id","gameday","home_team","away_team","home_score","away_score"]],on="game_id",validate="one_to_one")
    fixed={r["game_id"]:r for r in json.loads((root/"nfl_total_residual_replay.json").read_text())["rows"]}
    archived=json.loads((root/"nfl_player_replay_validation.json").read_text())
    if archived["requested"]!=300:raise ValueError("Incorrect prop comparison sample")
    base={(x["game"],str(x["player"]),x["market"]):x for x in archived["rows"]}
    thresholds={}
    for x in archived["probabilityRows"]:
        thresholds.setdefault((x["game"],str(x["player"]),x["market"]),[]).append(x)
    targets=set(x[0] for x in base)&set(fixed)&non_ot
    if len(targets)<200:raise ValueError("Insufficient shared regulation cohort")
    point_rows=[];prob_rows=[];processed=set();unavailable=[]
    for (season,week),batch in f.groupby(["season","week"],sort=True):
        selected=batch[batch.game_id.isin(targets)]
        if selected.empty:continue
        cutoff=batch.gameday.min()
        def prior(x):return x[(x.gameday<cutoff)&(((x.season==season)&(x.week<week))|(x.season==season-1))].copy()
        reg=prior(p);temp=prior(t)
        if set(reg.game_id)&set(batch.game_id) or set(temp.game_id)&set(batch.game_id):raise ValueError("Target leakage")
        reg["w"]=np.where(reg.season==season,1.,.25);temp["current_season"]=temp.season==season
        table=pools(temp);ot=regulation_adjustment(reg,season)
        earlier=prior(players);earlier=earlier[earlier.game_id.isin(non_ot)]
        drives=temp[temp.game_id.isin(non_ot)]
        h=reg[reg.side=="home"][["game_id","drives","nonoffensive_points","w"]].rename(columns={"drives":"home_drives","nonoffensive_points":"home_non"})
        a=reg[reg.side=="away"][["game_id","drives","nonoffensive_points"]].rename(columns={"drives":"away_drives","nonoffensive_points":"away_non"})
        paired=h.merge(a,on="game_id",validate="one_to_one")
        for row in selected.itertuples(index=False):
            source=fixed[row.game_id]
            if (source["season"],source["week"])!=(season,week):raise ValueError("Forecast identity mismatch")
            home,away=norm(row.home_team),norm(row.away_team)
            center=np.array([row.pred_home,row.pred_away])-ot+source["total_shift"]/2
            final,_,_,work=simulate(reg,paired,table,home,away,center,int(season))
            m=scores(final,np.array([row.home_score,row.away_score]),None,np.random.default_rng(647))
            if any(abs(m[k]-source["score"][k])>1e-9 for k in m):raise ValueError("Frozen score trial mismatch")
            actual=players[players.game_id==row.game_id]
            for i,team in enumerate((home,away)):
                ev=build_evidence(earlier,drives,team)
                if ev is None:
                    unavailable.append({"game":row.game_id,"team":team,"reason":"No prior opportunity evidence"})
                    continue
                try: eff=efficiency_evidence(earlier,team,ev["ids"])
                except ValueError as e:
                    unavailable.append({"game":row.game_id,"team":team,"reason":str(e)})
                    continue
                counts=allocate(work[:,i,:],ev)
                outcomes={**counts,**allocate_yards(counts,eff)}
                index=actual[actual.team==team].set_index("player_id")
                for j,pid in enumerate(ev["ids"]):
                    if pid not in index.index:continue
                    a=index.loc[pid]
                    for market,field in FIELDS.items():
                        key=(row.game_id,pid,market)
                        if key not in base:continue
                        observed=float(a.rushing_yards+a.receiving_yards if field=="rush_rec_yards" else a[field])
                        draws=outcomes[field][:,j]
                        point_rows.append({"game":row.game_id,"season":int(season),"player":pid,"market":market,"control":float(base[key]["error"]),"candidate":float(draws.mean()-observed)})
                        for old in thresholds.get(key,[]):
                            y=int(observed>=old["line"])
                            if y!=old["outcome"]:raise ValueError("Threshold outcome disagreement")
                            prob_rows.append({"game":row.game_id,"season":int(season),"player":pid,"market":market,"line":old["line"],"outcome":y,"control":old["control"],"candidate":float(((draws>=old["line"]).sum()+.5)/(len(draws)+1))})
            processed.add(row.game_id)
    if processed!=targets or len(point_rows)<2000 or len(prob_rows)<2000:raise ValueError("Incomplete paired yardage replay")
    report={"target_games":len(targets),"matched_games":len(set(x["game"] for x in point_rows)),"observations":len(point_rows),"threshold_observations":len(prob_rows),"markets":{},"unavailable":unavailable,"limitations":["Previously studied disjoint prop sample, not a new independent holdout","Regulation workload excludes actual overtime games only for grading","Matched observed participants and archived production thresholds; no unobserved players assumed zero","Efficiency uses game-level per-opportunity proxies and no live opponent-specific efficiency adjustment","No touchdowns or production wiring"]}
    for market in FIELDS:
        a=[x for x in point_rows if x["market"]==market];b=[x for x in prob_rows if x["market"]==market]
        eligible=sum(k[0] in targets and k[2]==market for k in base)
        if len(a)<100 or len(b)<100 or len(a)<.6*eligible:raise ValueError("Insufficient paired market coverage: "+market)
        report["markets"][market]={"observations":len(a),"eligible":eligible,"coverage":len(a)/eligible,"control_mae":float(np.mean([abs(x["control"]) for x in a])),"candidate_mae":float(np.mean([abs(x["candidate"]) for x in a])),"mae":delta(a,"game","control","candidate"),"probabilities":{m:probability_delta(b,"control","candidate",m) for m in ("brier","logloss")}}
    (root/"nfl_yardage_accuracy.json").write_text(json.dumps({**report,"rows":point_rows,"probability_rows":prob_rows},indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__":main()
