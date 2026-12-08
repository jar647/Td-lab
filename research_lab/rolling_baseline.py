"""Provisional score-only benchmark; not a replay of production or timestamp-certified."""
import argparse
import json
from collections import defaultdict
from pathlib import Path
import pandas as pd
import math

def benchmark(frame, date_col, window=20):
    history=defaultdict(list)
    league=[]
    results=[]
    for date, batch in frame.sort_values(date_col).groupby(date_col,sort=True):
        # Freeze history for all games on the same date.
        for r in batch.itertuples(index=False):
            h,a=history[r.home_team][-window:],history[r.away_team][-window:]
            if min(len(h),len(a))<5 or len(league)<100: continue
            mean=lambda xs:sum(xs)/len(xs)
            home=(mean([x[0] for x in h])+mean([x[1] for x in a]))/2
            away=(mean([x[0] for x in a])+mean([x[1] for x in h]))/2
            advantage=mean(league[-1000:])/2
            home+=advantage; away-=advantage
            results.append(dict(game_id=r.game_id,date=str(date),margin_error=(home-away)-(r.home_score-r.away_score),total_error=(home+away)-(r.home_score+r.away_score),home_error=home-r.home_score,away_error=away-r.away_score,market_margin_error=(-r.closing_home_spread-(r.home_score-r.away_score)) if hasattr(r,"closing_home_spread") and pd.notna(r.closing_home_spread) else None,market_total_error=(r.closing_total-(r.home_score+r.away_score)) if hasattr(r,"closing_total") and pd.notna(r.closing_total) else None))
        for r in batch.itertuples(index=False):
            history[r.home_team].append((r.home_score,r.away_score))
            history[r.away_team].append((r.away_score,r.home_score))
            league.append(r.home_score-r.away_score)
    if not results: raise ValueError("No eligible games")
    return pd.DataFrame(results)

def summarize(rows):
    def stats(s):
        return dict(n=len(s),bias=float(s.mean()),mae=float(s.abs().mean()),rmse=float(math.sqrt((s*s).mean())))
    result={k:stats(rows[k]) for k in ["margin_error","total_error","home_error","away_error"]}
    for k in ["margin","total"]:
        mask=rows["market_"+k+"_error"].notna()
        if mask.any():
            result["paired_"+k]={"model":stats(rows.loc[mask,k+"_error"]),"market":stats(rows.loc[mask,"market_"+k+"_error"])}
    return result

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--sport",choices=["nfl","nba"],required=True)
    p.add_argument("--out",default="research_lab/local")
    args=p.parse_args()
    out=Path(args.out)
    df=pd.read_parquet(out/f"{args.sport}_games.parquet")
    rows=benchmark(df,"gameday" if args.sport=="nfl" else "game_date")
    report={"kind":"fixed rolling score benchmark, not production engine","limitations":["Earlier calendar dates only; exact historical feature publication times unavailable","No injuries or lineup features","Market timestamps unverified"],"all":summarize(rows),"by_year":{str(y):summarize(g) for y,g in rows.groupby(rows.date.str[:4])}}
    (out/f"{args.sport}_rolling_report.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__": main()
