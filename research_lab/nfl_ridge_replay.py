"""Research-only comparison; no odds inputs or realized target QB data."""
import json
from pathlib import Path
import pandas as pd
from nfl_score_model import fit,predict
from research_lab.rolling_baseline import benchmark,summarize

def main():
    out=Path("research_lab/local")
    df=pd.read_parquet(out/"nfl_games.parquet")
    df["week"]=df.game_id.str.extract(r"^\d{4}_(\d{2})_")[0].astype(int)
    base=benchmark(df,"gameday").set_index("game_id")
    rows=[]
    for (season,week),group in df.groupby(["season","week"]):
        if season<2017: continue
        # Prior weeks AND earlier dates; exclude postponed games from later dates.
        eligible=df[(df.gameday<group.gameday.min())]
        model=fit(eligible,int(season),int(week),use_qb=False)
        for r in group.itertuples(index=False):
            if r.game_id not in base.index or r.home_team not in model["offense"] or r.away_team not in model["offense"]: continue
            h,a=predict(model,r.home_team,r.away_team)
            b=base.loc[r.game_id]
            rows.append(dict(game_id=r.game_id,season=int(season),margin_error=h-a-r.home_score+r.away_score,total_error=h+a-r.home_score-r.away_score,home_error=h-r.home_score,away_error=a-r.away_score,market_margin_error=b.market_margin_error,market_total_error=b.market_total_error))
    result=pd.DataFrame(rows)
    report={"kind":"fixed opponent-adjusted ridge candidate, score-only","limitations":["No historical QB, injury, venue or drive features","Date-based history, not certified timestamps","Previously inspected years are exploratory, not untouched holdout"],"candidate":summarize(result),"rolling_same_games":summarize(base.loc[result.game_id]),"by_season":{str(s):summarize(g) for s,g in result.groupby("season")}}
    (out/"nfl_ridge_replay.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__": main()
