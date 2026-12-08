"""Exploratory paired NFL evaluation, preserving within-game dependencies."""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.nba_paired_uncertainty import delta

def probability_delta(rows,control,candidate,metric):
    f=pd.DataFrame(rows).copy()
    if not len(f):raise ValueError("Empty probability comparison")
    y=f.outcome
    for k in (control,candidate):
        p=f[k].clip(1e-9,1-1e-9)
        f[k+"_loss"]=(p-y)**2 if metric=="brier" else -(y*np.log(p)+(1-y)*np.log1p(-p))
    return delta(f.to_dict("records"),"game",control+"_loss",candidate+"_loss")

def main():
    root=Path("research_lab/local")
    report=json.loads((root/"nfl_player_replay.json").read_text())
    rows=report["shareRows"]
    probabilities=report["probabilityRows"]
    keys=("passYards","rushYards","recYards","receptions","rushRecYards")
    result={}
    for market in keys:
        subset=[r for r in rows if r["market"]==market]
        probs=[r for r in probabilities if r["market"]==market]
        result[market]={
            "mean_absolute_error":{"budget_vs_control":delta(subset,"game","control","budget"),"shares_vs_budget":delta(subset,"game","budget","candidate"),"shares_vs_control":delta(subset,"game","control","candidate")},
            "probability_loss":{metric:{name:probability_delta(probs,a,b,metric) for name,a,b in (("budget_vs_control","control","budget"),("shares_vs_budget","budget","shares"),("shares_vs_control","control","shares"))} for metric in ("brier","logloss")}}
    output={"markets":result,"limitations":["Exploratory conditional matched sample only","Thresholds from engine, not actual market lines","Game cluster bootstrap stratified by season; cross-game player dependence and multiple comparisons not corrected","Negative loss delta favors candidate; inherited mae_delta field denotes mean absolute difference of nonnegative losses for probability comparisons"]}
    (root/"nfl_paired_uncertainty.json").write_text(json.dumps(output,indent=2))
    print(json.dumps(output,indent=2))
if __name__=="__main__":main()
