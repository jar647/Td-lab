"""One frozen total-only residual model, fitted on earlier completed forecasts.
No odds inputs, no target scores, no post-hoc score edits.
"""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.nfl_generative_drive_replay import COLS,VALUES
from research_lab.nfl_script_replay import pools,simulate
from research_lab.nfl_regulation_anchor_replay import regulation_adjustment
from research_lab.nfl_drive_scoring_audit import norm
from research_lab.nfl_joint_score_replay import scores
from research_lab.nfl_script_score_comparison import compare

def features(center):
    h,a=np.asarray(center,float)
    return np.array([1.,(h+a-45)/10,abs(h-a)/10])

def correction(history,center):
    if len(history)<100:return 0.
    x=np.stack([features(c) for c,e in history])
    y=np.array([e for c,e in history],float)
    # Shrink all coefficients toward no adjustment. Equal weighting over a
    # fixed recent window; avoid forcing a full-game correction from small samples.
    beta=np.linalg.solve(x.T@x+np.diag([100.,100.,100.]),x.T@y)
    return float(np.clip(features(center)@beta,-3.,3.))

def main():
    root=Path("research_lab/local")
    t=pd.read_parquet(root/"nfl_drive_templates.parquet");t.gameday=pd.to_datetime(t.gameday)
    p=pd.read_parquet(root/"nfl_drive_outcomes.parquet");p.gameday=pd.to_datetime(p.gameday)
    p["ot_points"]=p.nonoffensive_points-p.reg_nonoffensive_points+sum(int(v)*(p["n"+str(v)]-p["reg_n"+str(v)]) for v in VALUES)
    p=p.drop(columns=["drives","nonoffensive_points",*COLS]).rename(columns={"reg_"+k:k for k in ["drives","nonoffensive_points",*COLS]})
    g=pd.read_parquet(root/"nfl_games.parquet");g.gameday=pd.to_datetime(g.gameday)
    f=pd.read_parquet(root/"nfl_qb_forecasts.parquet").merge(g[["game_id","gameday","home_team","away_team","home_score","away_score"]],on="game_id",validate="one_to_one")
    old=json.loads((root/"nfl_regulation_anchor_replay.json").read_text())["rows"]
    old={r["game_id"]:r for r in old}
    previous=json.loads((root/"nfl_generative_drive_replay.json").read_text())["rows"]
    history=[];rows=[]
    for (season,week),batch in f.groupby(["season","week"],sort=True):
        cutoff=batch.gameday.min()
        def prior(x):return x[(x.gameday<cutoff)&(((x.season==season)&(x.week<week))|(x.season==season-1))].copy()
        reg=prior(p);templates=prior(t)
        if set(reg.game_id)&set(batch.game_id) or set(templates.game_id)&set(batch.game_id):raise ValueError("Target leakage")
        if reg.game_id.nunique()<100 or len(templates)<2000:continue
        reg["w"]=np.where(reg.season==season,1.,.25);templates["current_season"]=templates.season==season
        table=pools(templates);ot=regulation_adjustment(reg,season)
        h=reg[reg.side=="home"][["game_id","drives","nonoffensive_points","w"]].rename(columns={"drives":"home_drives","nonoffensive_points":"home_non"})
        a=reg[reg.side=="away"][["game_id","drives","nonoffensive_points"]].rename(columns={"drives":"away_drives","nonoffensive_points":"away_non"})
        paired=h.merge(a,on="game_id",validate="one_to_one")
        # Freeze training before the entire target week.
        training=[(x["center"],x["residual"]) for x in history if x["gameday"]<cutoff][-500:]
        new=[]
        for r in batch.itertuples(index=False):
            if r.game_id not in old:continue
            source=old[r.game_id]
            if (source["season"],source["week"])!=(season,week):raise ValueError("Invalid archived forecast identity")
            center=np.array([r.pred_home,r.pred_away],float)
            target=center-ot
            shift=correction(training,center)
            adjusted=target+shift/2
            if abs((adjusted[0]-adjusted[1])-(target[0]-target[1]))>1e-9:raise ValueError("Total adjustment changed anchor margin")
            final,_,_,_=simulate(reg,paired,table,norm(r.home_team),norm(r.away_team),adjusted,int(season))
            candidate=scores(final,np.array([r.home_score,r.away_score]),None,np.random.default_rng(647))
            rows.append({"game_id":r.game_id,"season":int(season),"week":int(week),"score":candidate,"regulation":source["regulation"],"total_shift":shift,"training_games":len(training)})
            # Archived base forecast error is available only after settlement.
            new.append({"gameday":r.gameday,"center":center,"residual":-source["regulation"]["total_error"]})
        history.extend(new)
    if len(rows)<1900 or len(rows)!=len(old):raise ValueError("Incomplete matched replay")
    versus=compare(previous,rows)
    def report(subset):
        d={}
        for k in ("total_error","margin_error","energy","win_brier","margin_brier","total_brier","team_total_brier"):
            a=np.array([x["regulation"][k] for x in subset]);b=np.array([x["score"][k] for x in subset])
            e=k.endswith("_error")
            diff=np.abs(b)-np.abs(a) if e else b-a
            blocks=pd.DataFrame({"d":diff,"season":[r["season"] for r in subset],"week":[r["week"] for r in subset]}).groupby(["season","week"]).d.agg(["sum","count"]).to_numpy()
            q=blocks[np.random.default_rng(647).integers(0,len(blocks),(3000,len(blocks)))].sum(axis=1)
            d[k]={"base":float(np.abs(a).mean() if e else a.mean()),"candidate":float(np.abs(b).mean() if e else b.mean()),"delta":float(diff.mean()),"weekly_block_95":np.quantile(q[:,0]/q[:,1],[.025,.975]).tolist()}
            if e:d[k].update(base_bias=float(a.mean()),candidate_bias=float(b.mean()))
        return {"games":len(subset),"mean_total_shift":float(np.mean([r["total_shift"] for r in subset])),"metrics":d}
    result={"all":report(rows),"by_season":{str(s):report([r for r in rows if r["season"]==s]) for s in sorted({r["season"] for r in rows})},"versus_previous_controls":versus,"limitations":["One exploratory total-only residual specification; historical seasons previously examined","Target-week outcomes excluded from training; prior archived regulation forecast errors only","Preserves anchor margin, not guaranteed realized simulated margin","No player workload nonregression yet; do not promote unless total and spread evidence supports it"]}
    (root/"nfl_total_residual_replay.json").write_text(json.dumps({**result,"rows":rows},indent=2))
    print(json.dumps(result,indent=2))
if __name__=="__main__":main()
