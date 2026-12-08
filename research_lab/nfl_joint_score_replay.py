"""Research-only joint score distribution, not a drive-by-drive simulator."""
import json
from pathlib import Path
import numpy as np
import pandas as pd

def sample_scores(center,residuals,rng,paired):
    n=len(residuals)
    ix=rng.integers(0,n,1000)
    jx=ix if paired else rng.integers(0,n,1000)
    return np.maximum(0,np.rint(center+np.column_stack([residuals[ix,0],residuals[jx,1]]))).astype(int)

def scores(draws,actual,tie,rng):
    tied=draws[:,0]==draws[:,1]
    # Reweight final ties only when the sample contains both groups.
    w=np.full(len(draws),1/len(draws))
    if tie is not None and tied.any() and not tied.all():
        w[tied]=tie/tied.sum();w[~tied]=(1-tie)/(~tied).sum()
    if abs(w.sum()-1)>1e-9 or (draws<0).any():raise ValueError("Invalid score distribution")
    h,a=draws.T
    margin=h-a;total=h+a
    assert np.all((total-margin)%2==0)
    actual=np.asarray(actual,dtype=float)
    if actual.shape!=(2,) or not np.isfinite(actual).all() or (actual<0).any() or (actual!=np.floor(actual)).any():raise ValueError("Invalid observed final score")
    actual=actual.astype(int)
    am=actual[0]-actual[1];at=actual.sum()
    outcome=int(np.sign(am))+1
    p=np.array([w[margin<0].sum(),w[margin==0].sum(),w[margin>0].sum()])
    brier=float(np.sum((p-np.eye(3)[outcome])**2))
    logloss=float(-np.log(max(1e-6,p[outcome])))
    def threshold_loss(values,observed,thresholds):
        return float(np.mean([(w[values>=line].sum()-float(observed>=line))**2 for line in thresholds]))
    # Energy score uses exact first expectation and independent Monte Carlo
    # estimate of the pair-distance term. Same random seed per candidate.
    i=rng.choice(len(draws),4096,p=w);j=rng.choice(len(draws),4096,p=w)
    energy=float(w@np.linalg.norm(draws-actual,axis=1)-.5*np.linalg.norm(draws[i]-draws[j],axis=1).mean())
    return {"energy":energy,"win_brier":brier,"win_logloss":logloss,"margin_brier":threshold_loss(margin,am,[-14,-7,-3,0,3,7,14]),"total_brier":threshold_loss(total,at,[35,40,45,50,55]),"team_total_brier":.5*(threshold_loss(h,actual[0],[14,21,28,35])+threshold_loss(a,actual[1],[14,21,28,35])),"tie_probability":float(p[1]),"margin_error":float(w@margin-am),"total_error":float(w@total-at),"home_error":float(w@h-actual[0]),"away_error":float(w@a-actual[1])}

def main():
    root=Path("research_lab/local")
    f=pd.read_parquet(root/"nfl_qb_forecasts.parquet")
    g=pd.read_parquet(root/"nfl_games.parquet")[["game_id","home_score","away_score"]]
    f=f.merge(g,on="game_id",validate="one_to_one")
    history=[];ties=[];rows=[]
    for (season,week),batch in f.groupby(["season","week"],sort=True):
        past=np.asarray(history[-1000:],dtype=float)
        if len(past)>=300:
            tie=(sum(ties[-1000:])+.5)/(len(past)+100)
            for r in batch.itertuples(index=False):
                center=np.array([r.pred_home,r.pred_away])
                actual=np.array([r.home_score,r.away_score],dtype=int)
                if not np.isfinite(center).all():raise ValueError("Invalid score forecast")
                rec={"game":r.game_id,"season":int(season),"week":int(week)}
                for name,paired in (("independent",False),("paired",True)):
                    d=sample_scores(center,past,np.random.default_rng(6472026),paired)
                    rec[name]=scores(d,actual,tie,np.random.default_rng(647))
                rows.append(rec)
        # Freeze target week: append observed residuals only after all forecasts.
        history.extend((r.home_score-r.pred_home,r.away_score-r.pred_away) for r in batch.itertuples(index=False))
        ties.extend(int(r.home_score==r.away_score) for r in batch.itertuples(index=False))
    if len(rows)<1900:raise ValueError("Insufficient joint score coverage")
    def summary(name,subset):
        keys=subset[0][name].keys()
        out={}
        for k in keys:
            a=np.array([r[name][k] for r in subset])
            out[k]={"bias":float(a.mean()),"mae":float(np.abs(a).mean()),"rmse":float(np.sqrt(np.mean(a*a)))} if k.endswith("_error") else float(a.mean())
        return out
    report={"games":len(rows),"models":{k:summary(k,rows) for k in ("independent","paired")},"by_season":{str(s):{k:summary(k,[r for r in rows if r["season"]==s]) for k in ("independent","paired")} for s in sorted({r["season"] for r in rows})},"limitations":["Score residual distribution, not event-level NFL drive simulator","Historical QB proxy and prior-week data, not certified injury snapshots","1000 research draws, tie reweighting only where supported","Fixed statistical thresholds, no historical sportsbook odds used in forecasts","Exploratory seasons already inspected"]}
    (root/"nfl_joint_score_replay.json").write_text(json.dumps({**report,"rows":rows},indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__":main()
