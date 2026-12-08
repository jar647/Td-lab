"""Chronological score-only NFL probability benchmark; never uses target outcomes as inputs."""
import json
import math
from pathlib import Path
import numpy as np
import pandas as pd

def main():
    out=Path("research_lab/local")
    f=pd.read_parquet(out/"nfl_qb_forecasts.parquet")
    g=pd.read_parquet(out/"nfl_games.parquet")[["game_id","home_score","away_score"]]
    f=f.merge(g,on="game_id",validate="one_to_one")
    rows=[];prior=[]
    cdf=lambda x: .5*(1+math.erf(x/math.sqrt(2)))
    for (season,week),batch in f.groupby(["season","week"],sort=True):
        hist=np.asarray(prior[-1000:],dtype=float)
        if len(hist)>=300:
            margin_res=hist[:,0];total_res=hist[:,1]
            sd=max(1.,float(np.std(margin_res,ddof=1)))
            lo_m,hi_m=np.quantile(margin_res,[.1,.9]);lo_t,hi_t=np.quantile(total_res,[.1,.9])
            for r in batch.itertuples(index=False):
                actual_margin=r.home_score-r.away_score;actual_total=r.home_score+r.away_score
                margin=actual_margin+r.margin_error;total=actual_total+r.total_error
                # Continuity-corrected three-way outcome, not a conditional moneyline price.
                away=cdf((-.5-margin)/sd);home=1-cdf((.5-margin)/sd)
                normal=np.array([away,max(0.,1-away-home),home])
                simulated=np.rint(margin+margin_res)
                empirical=(np.array([(simulated<0).sum(),(simulated==0).sum(),(simulated>0).sum()])+1)/(len(hist)+3)
                row={"game_id":r.game_id,"season":int(season),"week":int(week),"outcome":int(np.sign(actual_margin)+1),"margin80":bool(margin+lo_m<=actual_margin<=margin+hi_m),"total80":bool(total+lo_t<=actual_total<=total+hi_t)}
                for name,p in [("normal",normal),("empirical",empirical)]:
                    p=np.clip(p,1e-8,1);p/=p.sum()
                    row[name+"_brier"]=float(np.sum((p-np.eye(3)[row["outcome"]])**2))
                    row[name+"_logloss"]=float(-np.log(p[row["outcome"]]))
                    row[name+"_home"]=float(p[2]);row[name+"_tie"]=float(p[1])
                rows.append(row)
        prior.extend((-float(r.margin_error),-float(r.total_error)) for r in batch.itertuples(index=False))
    a=pd.DataFrame(rows)
    if len(a)<1900:raise ValueError("Insufficient NFL probability coverage")
    def metrics(k):
        p=a[k+"_home"];y=a.outcome.eq(2)
        bins=[]
        for lo in np.arange(0,1,.1):
            mask=(p>=lo)&(p<lo+.1)
            if mask.any():bins.append({"from":round(float(lo),1),"n":int(mask.sum()),"predicted":float(p[mask].mean()),"observed":float(y[mask].mean())})
        return {"brier_three_class":float(a[k+"_brier"].mean()),"logloss":float(a[k+"_logloss"].mean()),"home_ece":sum(b["n"]*abs(b["predicted"]-b["observed"]) for b in bins)/len(a),"mean_tie_probability":float(a[k+"_tie"].mean()),"home_calibration":bins}
    report={"kind":"NFL chronological score-only probability benchmark","games":len(a),"models":{k:metrics(k) for k in ("normal","empirical")},"actual_tie_rate":float(a.outcome.eq(1).mean()),"margin80_coverage":float(a.margin80.mean()),"total80_coverage":float(a.total80.mean()),"limitations":["Prior-week residuals and last-observed QB proxy","Tie probability based on rounded margins, not an explicit overtime process","Not full drive simulation or market pricing","Exploratory seasons, no independent holdout"]}
    a.to_parquet(out/"nfl_probability_forecasts.parquet",index=False)
    (out/"nfl_probability_replay.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__":main()
