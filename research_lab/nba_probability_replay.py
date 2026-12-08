"""Score-only probability research, not production possession-draw calibration."""
import json
import math
from pathlib import Path
import numpy as np
import pandas as pd

def evaluate(frame):
    past=[]
    records=[]
    for date,batch in frame.sort_values(["game_date","game_id"]).groupby("game_date",sort=True):
        hist=np.asarray(past[-1500:],dtype=float)
        if len(hist)>=300:
            margin_res=hist[:,0]
            total_res=hist[:,1]
            sd=max(1.,float(np.std(margin_res,ddof=1)))
            lo_m,hi_m=np.quantile(margin_res,[.1,.9])
            lo_t,hi_t=np.quantile(total_res,[.1,.9])
            for row in batch.itertuples(index=False):
                margin=row.pred_home-row.pred_away
                total=row.pred_home+row.pred_away
                actual_margin=row.home_score-row.away_score
                actual_total=row.home_score+row.away_score
                # Both probabilities share the identical point forecast.
                normal=.5*(1+math.erf(margin/(sd*math.sqrt(2))))
                empirical=(np.sum(margin+margin_res>0)+.5*np.sum(margin+margin_res==0)+1)/(len(hist)+2)
                records.append({"game_id":row.game_id,"date":date,"season":int(row.season),"won":int(actual_margin>0),"normal":float(normal),"empirical":float(empirical),"margin80":bool(margin+lo_m<=actual_margin<=margin+hi_m),"total80":bool(total+lo_t<=actual_total<=total+hi_t)})
        # Residual = actual minus prediction; entire calendar date remains frozen.
        past.extend((float(r.home_score-r.away_score-r.pred_home+r.pred_away),float(r.home_score+r.away_score-r.pred_home-r.pred_away)) for r in batch.itertuples(index=False))
    return pd.DataFrame(records)

def metrics(frame,k):
    p=frame[k].clip(.000001,.999999)
    y=frame.won
    bins=[]
    for lo in np.arange(0,1,.1):
        mask=(p>=lo)&(p<lo+.1)
        if mask.any():bins.append({"from":round(float(lo),1),"n":int(mask.sum()),"predicted":float(p[mask].mean()),"observed":float(y[mask].mean())})
    return {"n":len(frame),"brier":float(((p-y)**2).mean()),"logloss":float(-(y*np.log(p)+(1-y)*np.log(1-p)).mean()),"calibration":bins,"ece":sum(b["n"]*abs(b["predicted"]-b["observed"]) for b in bins)/len(frame)}
def main():
    out=Path("research_lab/local")
    frame=pd.read_parquet(out/"nba_ridge_forecasts.parquet")
    rows=evaluate(frame)
    if len(rows)<8500:raise ValueError("Insufficient probability replay coverage")
    report={"kind":"Chronological NBA score-only probability benchmark","games":len(rows),"models":{k:metrics(rows,k) for k in ("normal","empirical")},"margin80_coverage":float(rows.margin80.mean()),"total80_coverage":float(rows.total80.mean()),"by_season":{str(s):{k:metrics(g,k) for k in ("normal","empirical")} for s,g in rows.groupby("season")},"limitations":["Historical score-only forecasts; not production possession simulation probabilities","No odds or player availability","Exploratory seasons already inspected; no independent holdout","Intervals use prior residuals, not joint legal score simulations"]}
    rows.to_parquet(out/"nba_probability_forecasts.parquet",index=False)
    (out/"nba_probability_replay.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__":main()
