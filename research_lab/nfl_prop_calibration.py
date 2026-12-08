"""Research-only marginal calibration of fixed NFL prop thresholds.
Do not substitute these marginal estimates into joint parlay calculations.
"""
import json
import sys
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.nba_paired_uncertainty import probability_delta

def sigmoid(x):
    return 1/(1+np.exp(-np.clip(x,-35,35)))

def logits(p):
    p=np.clip(np.asarray(p,dtype=float),1e-6,1-1e-6)
    return np.log(p/(1-p))

def fit(history):
    x=np.column_stack([np.ones(len(history)),logits(history.control)])
    y=history.outcome.to_numpy(dtype=float)
    # Equal game weighting prevents large slates of related thresholds from
    # overwhelming smaller games. Prior centered on identity calibration.
    w=1/history.groupby("game").game.transform("size").to_numpy(dtype=float)
    center=np.array([0.,1.]);beta=center.copy()
    penalty=np.diag([10.,10.])
    for _ in range(40):
        p=sigmoid(x@beta)
        grad=x.T@(w*(p-y))+penalty@(beta-center)
        h=x.T@((w*p*(1-p))[:,None]*x)+penalty
        update=np.linalg.solve(h,grad)
        beta-=update
        if np.max(np.abs(update))<1e-9:break
    if not np.isfinite(beta).all():raise ValueError("Invalid calibration fit")
    # Monotonicity keeps ordered thresholds ordered.
    if beta[1]<=0:return center
    return beta

def scores(y,p):
    p=np.clip(p,1e-6,1-1e-6)
    bins=np.minimum(9,(p*10).astype(int))
    return {"brier":float(np.mean((p-y)**2)),"logloss":float(np.mean(-(y*np.log(p)+(1-y)*np.log1p(-p)))),"ece":float(sum(abs(np.sum(p[bins==i]-y[bins==i])) for i in range(10))/len(y))}

def main():
    root=Path("research_lab/local")
    raw=json.loads((root/"nfl_player_replay.json").read_text())
    f=pd.DataFrame(raw["probabilityRows"])
    validation="--validation" in sys.argv
    f["week"]=f.game.str.extract(r"^\d{4}_(\d{2})_")[0].astype(int)
    if f.duplicated(["game","player","market","line"]).any():raise ValueError("Duplicate historical forecasts")
    if not f.control.between(0,1).all() or not f.outcome.isin([0,1]).all():raise ValueError("Invalid probabilities or labels")
    targets=f
    if validation:
        hold=json.loads((root/"nfl_player_replay_validation.json").read_text())
        if hold["requested"]!=300:raise ValueError("Unexpected validation sample")
        targets=pd.DataFrame(hold["probabilityRows"])
        targets["week"]=targets.game.str.extract(r"^\d{4}_(\d{2})_")[0].astype(int)
        if set(f.game)&set(targets.game):raise ValueError("Validation target overlap")
        if targets.game.nunique()<270 or targets.duplicated(["game","player","market","line"]).any():raise ValueError("Incomplete or duplicate validation rows")
        if not targets.control.between(0,1).all() or not targets.outcome.isin([0,1]).all():raise ValueError("Invalid validation probability or label")
    reports={};outputs=[]
    for market,g in targets.groupby("market"):
        train=f[f.market==market]
        rows=[]
        for (season,week),batch in g.groupby(["season","week"],sort=True):
            # Freeze the whole target week. Training uses previous seasons
            # and prior weeks exclusively, not the target observations.
            prior=train[(train.season<season)|((train.season==season)&(train.week<week))]
            if prior.game.nunique()<30 or len(prior)<300:continue
            beta=fit(prior)
            # Explicitly verify target labels do not enter the training set.
            if set(prior.game)&set(batch.game):raise ValueError("Calibration target leakage")
            b=batch.copy()
            b["calibrated"]=sigmoid(beta[0]+beta[1]*logits(b.control))
            b["training_games"]=prior.game.nunique()
            b["intercept"]=beta[0];b["slope"]=beta[1]
            rows.append(b)
        if not rows:raise ValueError("Insufficient chronological calibration sample")
        a=pd.concat(rows,ignore_index=True)
        y=a.outcome.to_numpy(dtype=float)
        reports[market]={"observations":len(a),"games":int(a.game.nunique()),"control":scores(y,a.control.to_numpy()),"calibrated":scores(y,a.calibrated.to_numpy()),"by_season":{str(s):{"games":int(z.game.nunique()),"control":scores(z.outcome.to_numpy(dtype=float),z.control.to_numpy()),"calibrated":scores(z.outcome.to_numpy(dtype=float),z.calibrated.to_numpy())} for s,z in a.groupby("season")}}
        reports[market]["paired_uncertainty"]={metric:probability_delta(a[["game","season","outcome","control","calibrated"]].to_dict("records"),"control","calibrated",metric) for metric in ("brier","logloss")}
        reports[market]["season_robustness"]={metric:{"improved_seasons":sum(v["calibrated"][metric]<v["control"][metric] for v in reports[market]["by_season"].values()),"evaluated_seasons":len(reports[market]["by_season"])} for metric in ("brier","logloss","ece")}
        outputs.append(a)
    stem="nfl_prop_calibration_validation" if validation else "nfl_prop_calibration"
    pd.concat(outputs,ignore_index=True).to_parquet(root/(stem+".parquet"),index=False)
    result={"markets":reports,"limitations":["Exploratory chronological calibration on previously inspected seasons; not independent holdout","Conditional matched players and fixed engine thresholds, not sportsbook prices","Marginal postprocessing only; must not be used to price correlated parlays or replace shared draws","Fixed ridge penalty and 30-game minimum chosen for research; game-cluster intervals exploratory, do not account for all temporal dependence"]}
    result["validation"]=validation
    if validation:result["limitations"].append("Disjoint target games; calibrator trained solely on earlier original-sample games, not validation labels; not a fully independent temporal holdout")
    (root/(stem+".json")).write_text(json.dumps(result,indent=2))
    print(json.dumps(result,indent=2))
if __name__=="__main__":main()
