"""Test final-to-regulation score adjustments on archived prior-only NFL inputs."""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.nfl_generative_drive_replay import COLS,VALUES
from research_lab.nfl_script_replay import pools,simulate
from research_lab.nfl_drive_scoring_audit import norm
from research_lab.nfl_joint_score_replay import scores
from research_lab.nfl_script_score_comparison import METRICS

def regulation_adjustment(p,season):
    """Weighted historical overtime contribution by venue; only prior games."""
    if len(p)<200:raise ValueError("Insufficient prior overtime evidence")
    if (p.ot_points<0).any():raise ValueError("Invalid historical overtime score")
    return np.asarray([np.average(p.loc[p.side==side,"ot_points"],weights=np.where(p.loc[p.side==side,"season"]==season,1.,.25)) for side in ("home","away")],float)

def main():
    root=Path("research_lab/local")
    t=pd.read_parquet(root/"nfl_drive_templates.parquet");t.gameday=pd.to_datetime(t.gameday)
    p=pd.read_parquet(root/"nfl_drive_outcomes.parquet");p.gameday=pd.to_datetime(p.gameday)
    p["ot_points"]=p.nonoffensive_points-p.reg_nonoffensive_points+sum(int(v)*(p["n"+str(v)]-p["reg_n"+str(v)]) for v in VALUES)
    p=p.drop(columns=["drives","nonoffensive_points",*COLS]).rename(columns={"reg_"+k:k for k in ["drives","nonoffensive_points",*COLS]})
    g=pd.read_parquet(root/"nfl_games.parquet");g.gameday=pd.to_datetime(g.gameday)
    f=pd.read_parquet(root/"nfl_qb_forecasts.parquet").merge(g[["game_id","gameday","home_team","away_team","home_score","away_score"]],on="game_id",validate="one_to_one")
    old=json.loads((root/"nfl_script_replay.json").read_text())["rows"]
    old={r["game_id"]:r for r in old}
    historical=[];rows=[]
    for (season,week),batch in f.groupby(["season","week"],sort=True):
        cutoff=batch.gameday.min()
        def prior(x):return x[(x.gameday<cutoff)&(((x.season==season)&(x.week<week))|(x.season==season-1))].copy()
        reg=prior(p);templates=prior(t)
        if set(reg.game_id)&set(batch.game_id) or set(templates.game_id)&set(batch.game_id):raise ValueError("Target leakage")
        if reg.game_id.nunique()>=100 and len(templates)>=2000:
            reg["w"]=np.where(reg.season==season,1.,.25);templates["current_season"]=templates.season==season
            table=pools(templates)
            ot=regulation_adjustment(reg,season)
            past=np.asarray(historical[-300:],float)
            bias=past.mean(axis=0)*len(past)/(len(past)+300) if len(past)>=100 else np.zeros(2)
            # Frozen conservative prior-only residual correction; no fitted target labels.
            bias=np.clip(bias,-1.5,1.5)
            h=reg[reg.side=="home"][["game_id","drives","nonoffensive_points","w"]].rename(columns={"drives":"home_drives","nonoffensive_points":"home_non"})
            a=reg[reg.side=="away"][["game_id","drives","nonoffensive_points"]].rename(columns={"drives":"away_drives","nonoffensive_points":"away_non"})
            paired=h.merge(a,on="game_id",validate="one_to_one")
            for r in batch.itertuples(index=False):
                if r.game_id not in old:continue
                if (old[r.game_id]["season"],old[r.game_id]["week"])!=(season,week):raise ValueError("Mismatched historical identity")
                actual=np.array([r.home_score,r.away_score],dtype=int)
                center=np.array([r.pred_home,r.pred_away])
                rec={"game_id":r.game_id,"season":int(season),"week":int(week),"control":old[r.game_id]["score"],"ot_adjustment":ot.tolist(),"prior_bias":bias.tolist()}
                for name,target in (("regulation",center-ot),("regulation_bias",center-ot+bias)):
                    final,regscore,_,_=simulate(reg,paired,table,norm(r.home_team),norm(r.away_team),target,int(season))
                    rec[name]=scores(final,actual,None,np.random.default_rng(647))
                rows.append(rec)
        historical.extend((r.home_score-r.pred_home,r.away_score-r.pred_away) for r in batch.itertuples(index=False))
    if len(rows)<1900:raise ValueError("Insufficient matched games")
    def paired(name,k):
        a=np.array([r["control"][k] for r in rows]);b=np.array([r[name][k] for r in rows])
        d=np.abs(b)-np.abs(a) if k.endswith("_error") else b-a
        blocks=pd.DataFrame({"d":d,"season":[r["season"] for r in rows],"week":[r["week"] for r in rows]}).groupby(["season","week"]).d.agg(["sum","count"]).to_numpy()
        q=blocks[np.random.default_rng(647).integers(0,len(blocks),(3000,len(blocks)))].sum(axis=1)
        return {"control":float(np.abs(a).mean() if k.endswith("_error") else a.mean()),"candidate":float(np.abs(b).mean() if k.endswith("_error") else b.mean()),"delta":float(d.mean()),"control_bias":float(a.mean()) if k.endswith("_error") else None,"candidate_bias":float(b.mean()) if k.endswith("_error") else None,"weekly_block_95":np.quantile(q[:,0]/q[:,1],[.025,.975]).tolist()}
    report={"games":len(rows),"mean_prior_overtime_points":np.mean([r["ot_adjustment"] for r in rows],axis=0).tolist(),"mean_prior_bias_adjustment":np.mean([r["prior_bias"] for r in rows],axis=0).tolist(),"comparisons":{name:{k:paired(name,k) for k in METRICS} for name in ("regulation","regulation_bias")},"limitations":["Same retrospective sample, exploratory; not independent confirmation","Uses previous-week historical overtime contribution, not target observed overtime","Overtime clock remains approximate","Player workload nonregression must be checked before adoption"]}
    (root/"nfl_regulation_anchor_replay.json").write_text(json.dumps({**report,"rows":rows},indent=2));print(json.dumps(report,indent=2))
if __name__=="__main__":main()
