"""NBA score-only research candidate; never consumes target scores or odds as features."""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.rolling_baseline import benchmark,summarize

TEAMS=tuple(range(1,31))
INDEX={t:i for i,t in enumerate(TEAMS)}
N=62
HALF_LIFE_DAYS=120.
PENALTY=12.
def design(offense,defense,venue):
    x=np.zeros(N)
    x[0]=1.;x[1]=venue
    x[2+INDEX[int(offense)]]=1.
    x[32+INDEX[int(defense)]]=1.
    return x

def fit_predict(frame):
    # Online decayed sufficient statistics; forecast whole date before updates.
    xx=np.zeros((N,N));xy=np.zeros(N)
    reg=np.full(N,PENALTY);reg[0]=1e-6;reg[1]=12.
    prior=np.zeros(N);prior[0]=110.;prior[1]=2.5
    last=None
    results=[]
    count=0
    for date,batch in frame.sort_values(["game_date","game_id"]).groupby("game_date",sort=True):
        current=pd.Timestamp(date)
        if last is not None:
            decay=2**(-((current-last).days)/HALF_LIFE_DAYS)
            xx*=decay;xy*=decay
        last=current
        beta=np.linalg.solve(xx+np.diag(reg),xy+reg*prior)
        for r in batch.itertuples(index=False):
            h=design(r.home_team,r.away_team,.5)
            a=design(r.away_team,r.home_team,-.5)
            if count>=100:
                results.append(dict(game_id=r.game_id,season=int(r.season),game_date=date,pred_home=float(h@beta),pred_away=float(a@beta)))
        for r in batch.itertuples(index=False):
            for x,y in ((design(r.home_team,r.away_team,.5),r.home_score),(design(r.away_team,r.home_team,-.5),r.away_score)):
                xx+=np.outer(x,x);xy+=x*float(y)
            count+=1
    return pd.DataFrame(results)

def self_test():
    rows=[]
    for i in range(102):
        rows.append(dict(game_id=i,season=2019,game_date=str(pd.Timestamp("2018-10-01")+pd.Timedelta(days=i)),home_team=1,away_team=2,home_score=110,away_score=100))
    rows.append(dict(rows[-1],game_id=102))
    d=pd.DataFrame(rows)
    a=fit_predict(d)
    d.loc[d.game_id==101,["home_score","away_score"]]=[200,1]
    b=fit_predict(d)
    # Both forecasts on the affected date must be invariant to either outcome.
    assert a.equals(b),"Same-day leakage"
    assert (a.pred_home>a.pred_away).all(),"Score orientation"

def main():
    self_test()
    out=Path("research_lab/local")
    games=pd.read_parquet(out/"nba_games.parquet")
    if games.game_id.duplicated().any():raise ValueError("Duplicate NBA games")
    baseline=benchmark(games,"game_date").set_index("game_id")
    forecasts=fit_predict(games).merge(games[["game_id","home_score","away_score"]],on="game_id",validate="one_to_one")
    forecasts=forecasts[forecasts.game_id.isin(baseline.index)].copy()
    forecasts["home_error"]=forecasts.pred_home-forecasts.home_score
    forecasts["away_error"]=forecasts.pred_away-forecasts.away_score
    forecasts["margin_error"]=forecasts.home_error-forecasts.away_error
    forecasts["total_error"]=forecasts.home_error+forecasts.away_error
    forecasts["market_margin_error"]=np.nan
    forecasts["market_total_error"]=np.nan
    control=baseline.loc[forecasts.game_id].copy()
    control["season"]=forecasts.season.to_numpy()
    report={"kind":"fixed recency-weighted opponent-adjusted NBA scoring candidate","parameters":{"half_life_days":HALF_LIFE_DAYS,"penalty":PENALTY},"models":{"candidate":summarize(forecasts),"rolling_same_games":summarize(control)},"by_season":{k:{str(s):summarize(g) for s,g in f.groupby("season")} for k,f in (("candidate",forecasts),("rolling",control))},"limitations":["Score-only; no player availability, pace, neutral venue or market lines","Same-date freeze, no certified feature timestamps","All seasons exploratory, not an untouched holdout","Not a replay of LeakLine possession engine"]}
    forecasts.to_parquet(out/"nba_ridge_forecasts.parquet",index=False)
    (out/"nba_ridge_replay.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__":main()
