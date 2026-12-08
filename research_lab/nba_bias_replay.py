"""Exploratory residual correction: fit only on completed earlier calendar dates."""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.rolling_baseline import summarize

def main():
    out=Path("research_lab/local")
    games=pd.read_parquet(out/"nba_ridge_forecasts.parquet")
    games=games.sort_values(["game_date","game_id"])
    variants={k:[] for k in ("control","rolling_residual","season_residual")}
    past=[]
    for date,batch in games.groupby("game_date",sort=True):
        season=int(batch.season.iloc[0])
        recent=[r for r in past if r[0]<date][-500:]
        current=[r for r in recent if r[1]==season]
        def correction(rows):
            if not rows:return 0.
            # Shrink to zero and cap correction; split equally between teams.
            return float(np.clip(-sum(r[2] for r in rows)/(len(rows)+100),-4.,4.))
        shifts={"control":0.,"rolling_residual":correction(recent),"season_residual":correction(current)}
        for name,shift in shifts.items():
            rows=batch.copy()
            rows["home_error"]+=shift/2
            rows["away_error"]+=shift/2
            rows["total_error"]+=shift
            variants[name].append(rows)
        past.extend((date,int(r.season),float(r.total_error)) for r in batch.itertuples(index=False))
    frames={k:pd.concat(v,ignore_index=True) for k,v in variants.items()}
    report={"kind":"NBA earlier-date residual correction","models":{k:summarize(v) for k,v in frames.items()},"by_season":{k:{str(s):summarize(g) for s,g in v.groupby("season")} for k,v in frames.items()},"limitations":["Exploratory, not independent holdout","Corrects total bias only, not possession or personnel modeling","Historical feature timestamps unavailable"]}
    (out/"nba_bias_replay.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__":main()
