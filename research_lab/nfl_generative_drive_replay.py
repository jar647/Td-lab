"""Research joint NFL score trials from audited historical drive outcomes."""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.nfl_drive_scoring_audit import norm
from research_lab.nfl_drive_outcome_archive import OUTCOMES
from research_lab.nfl_joint_score_replay import scores,sample_scores

VALUES=np.asarray(OUTCOMES,dtype=int)
COLS=["n"+str(v) for v in OUTCOMES]
def team_rates(p,team,opp,prior):
    # Fixed shrinkage to league scoring distribution; each offense and opposing
    # defense is estimated using historical drive counts, not sportsbook lines.
    attack=p[p.team==team];defense=p[p.opp==opp]
    def rate(a):
        counts=(a[COLS].to_numpy(float)*a.w.to_numpy()[:,None]).sum(axis=0)
        return (counts+60*prior)/(counts.sum()+60)
    z=(rate(attack)+rate(defense))/2
    if not np.isfinite(z).all() or (z<0).any() or abs(z.sum()-1)>1e-9:raise ValueError("Invalid scoring probabilities")
    return z

def tilt(prob,target):
    """Exponential tilt of legal drive outcomes, preserving support and normalization."""
    active=prob>0
    target=float(np.clip(target,VALUES[active].min(),VALUES[active].max()))
    lo,hi=-20.,20.
    for _ in range(48):
        mid=(lo+hi)/2
        z=np.zeros_like(prob)
        logits=np.log(prob[active])+mid*VALUES[active]
        z[active]=np.exp(logits-logits.max());z/=z.sum()
        if z@VALUES<target:lo=mid
        else:hi=mid
    if abs(z@VALUES-target)>1e-6:raise ValueError("Drive mean tilt did not converge")
    return z

def simulate(p,paired,home,away,n=1000,seed=6472026,center=None,anchor=0.):
    if not 1000<=n<=100000:raise ValueError("Invalid trial count")
    if not 0<=anchor<=1 or (anchor and (center is None or np.shape(center)!=(2,) or not np.isfinite(center).all())):raise ValueError("Invalid score anchor")
    rng=np.random.default_rng(seed)
    counts=(p[COLS].to_numpy(float)*p.w.to_numpy()[:,None]).sum(axis=0)
    league=counts/counts.sum()
    # Sample a shared historical game pace and nonoffensive scoring pair.
    # Prior pairing preserves observed correlation in these components.
    weights=paired.w.to_numpy(dtype=float,copy=True)
    if not np.isfinite(weights).all() or (weights<0).any() or weights.sum()<=0:raise ValueError("Invalid historical sampling weights")
    weights=weights/weights.sum()
    ix=rng.choice(len(paired),n,p=weights)
    drive_counts=paired[["home_drives","away_drives"]].to_numpy(int)[ix]
    nonoff=paired[["home_non","away_non"]].to_numpy(int)[ix]
    def avg(a):
        return float(np.average(a.drives,weights=a.w)) if len(a) else float(np.average(p.drives,weights=p.w))
    lg=float(np.average(p.drives,weights=p.w))
    expected=(avg(p[p.team==home])+avg(p[p.team==away])+avg(p[p.opp==home])+avg(p[p.opp==away]))/4
    delta=int(np.clip(np.rint(expected-lg),-2,2))
    drive_counts=np.clip(drive_counts+delta,3,30)
    out=nonoff.copy()
    for i,(t,o) in enumerate(((home,away),(away,home))):
        prob=team_rates(p,t,o,league)
        if anchor:
            # Conditional mean before drawing events: use prior weighted expected
            # drive count and nonoffensive scoring, not target outcomes.
            expected_drives=float(weights@np.clip(paired[["home_drives","away_drives"]].to_numpy(float)[:,i]+delta,3,30))
            expected_non=float(weights@paired[["home_non","away_non"]].to_numpy(float)[:,i])
            current=float(prob@VALUES)
            target=(float(center[i])-expected_non)/expected_drives
            prob=tilt(prob,(1-anchor)*current+anchor*target)
        for d in np.unique(drive_counts[:,i]):
            mask=drive_counts[:,i]==d
            alloc=rng.multinomial(int(d),prob,size=int(mask.sum()))
            if not np.all(alloc.sum(axis=1)==d):raise ValueError("Drive allocation invariant")
            out[mask,i]+=alloc@VALUES
    if out.shape!=(n,2) or (out<0).any() or not np.issubdtype(out.dtype,np.integer):raise ValueError("Invalid score trials")
    return out

def main():
    root=Path("research_lab/local")
    report=json.loads((root/"nfl_drive_outcomes.json").read_text())
    if report["coverage"]<.98 or min(report["season_coverage"].values())<.95:raise ValueError("Unapproved drive archive")
    p=pd.read_parquet(root/"nfl_drive_outcomes.parquet")
    p["gameday"]=pd.to_datetime(p.gameday)
    g=pd.read_parquet(root/"nfl_games.parquet")
    g["gameday"]=pd.to_datetime(g.gameday)
    f=pd.read_parquet(root/"nfl_qb_forecasts.parquet").merge(g[["game_id","gameday","home_team","away_team","home_score","away_score"]],on="game_id",validate="one_to_one")
    history=[];ties=[];rows=[]
    for (season,week),batch in f.groupby(["season","week"],sort=True):
        cutoff=batch.gameday.min()
        past=p[(p.gameday<cutoff)&(((p.season==season)&(p.week<week))|(p.season==season-1))].copy()
        if set(past.game_id)&set(batch.game_id):raise ValueError("Target leakage")
        past["w"]=np.where(past.season==season,1.,.25)
        home=past[past.side=="home"][["game_id","drives","nonoffensive_points","w"]].rename(columns={"drives":"home_drives","nonoffensive_points":"home_non"})
        away=past[past.side=="away"][["game_id","drives","nonoffensive_points"]].rename(columns={"drives":"away_drives","nonoffensive_points":"away_non"})
        paired=home.merge(away,on="game_id",validate="one_to_one")
        residual=np.asarray(history[-1000:],dtype=float)
        if len(residual)>=300 and len(paired)>=100:
            tie=(sum(ties[-1000:])+.5)/(len(residual)+100)
            for r in batch.itertuples(index=False):
                actual=np.array([r.home_score,r.away_score],dtype=int)
                center=np.array([r.pred_home,r.pred_away])
                ctrl=sample_scores(center,residual,np.random.default_rng(6472026),True)
                drive=simulate(past,paired,norm(r.home_team),norm(r.away_team))
                half=simulate(past,paired,norm(r.home_team),norm(r.away_team),center=center,anchor=.5)
                full=simulate(past,paired,norm(r.home_team),norm(r.away_team),center=center,anchor=1.)
                rows.append({"game_id":r.game_id,"season":int(season),"week":int(week),"control":scores(ctrl,actual,tie,np.random.default_rng(647)),"drive":scores(drive,actual,tie,np.random.default_rng(647)),"half_anchor":scores(half,actual,tie,np.random.default_rng(647)),"full_anchor":scores(full,actual,tie,np.random.default_rng(647))})
        history.extend((r.home_score-r.pred_home,r.away_score-r.pred_away) for r in batch.itertuples(index=False))
        ties.extend(int(r.home_score==r.away_score) for r in batch.itertuples(index=False))
    if len(rows)<1900:raise ValueError("Insufficient paired games")
    def summary(name):
        out={}
        for k in rows[0][name]:
            a=np.array([r[name][k] for r in rows])
            out[k]={"bias":float(a.mean()),"mae":float(abs(a).mean()),"rmse":float(np.sqrt(np.mean(a*a)))} if k.endswith("_error") else float(a.mean())
        return out
    def paired_ci(k,name):
        d=np.array([abs(r[name][k])-abs(r["control"][k]) if k.endswith("_error") else r[name][k]-r["control"][k] for r in rows])
        blocks=pd.DataFrame({"d":d,"season":[r["season"] for r in rows],"week":[r["week"] for r in rows]}).groupby(["season","week"]).d.agg(["sum","count"]).to_numpy()
        rng=np.random.default_rng(647)
        b=blocks[rng.integers(0,len(blocks),(3000,len(blocks)))].sum(axis=1)
        return {"loss_delta":float(d.mean()),"weekly_block_95":[float(v) for v in np.quantile(b[:,0]/b[:,1],[.025,.975])]}
    report={"games":len(rows),"models":{k:summary(k) for k in ("control","drive","half_anchor","full_anchor")},"paired_vs_control":{name:{k:paired_ci(k,name) for k in ("margin_error","total_error","energy","win_brier","margin_brier","total_brier","team_total_brier")} for name in ("drive","half_anchor","full_anchor")},"limitations":["1000 research trials per game; shared score draws across all game markets","Not yet linked to player workload draws or sequential score-dependent play calling","Final drive outcomes include overtime; historical final-tie reweighting is not an overtime engine","Anchor candidates inherit prior-only QB and venue adjustments from the score model; no historical confirmed injury or weather adjustment","Exploratory retrospective games, no independent holdout"]}
    (root/"nfl_generative_drive_replay.json").write_text(json.dumps({**report,"rows":rows},indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__":main()
