"""Research ablation: prior observed QB only; never target realized QB."""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from nfl_score_model import fit,predict
from research_lab.rolling_baseline import benchmark,summarize

def main():
    out=Path("research_lab/local")
    df=pd.read_parquet(out/"nfl_games.parquet")
    df["week"]=df.game_id.str.extract(r"^\d{4}_(\d{2})_")[0].astype(int)
    base=benchmark(df,"gameday").set_index("game_id")
    rows={k:[] for k in ("control","venue","qb_and_venue")}
    for (season,week),group in df.groupby(["season","week"]):
        if season<2017: continue
        eligible=df[df.gameday<group.gameday.min()].copy()
        control=fit(eligible.drop(columns=["location"]),int(season),int(week),use_qb=False)
        venue=fit(eligible,int(season),int(week),use_qb=False)
        qb=fit(eligible,int(season),int(week),use_qb=True)
        for r in group.itertuples(index=False):
            if r.game_id not in base.index or not {r.home_team,r.away_team}<=control["offense"].keys(): continue
            b=base.loc[r.game_id]
            for name,model in (("control",control),("venue",venue),("qb_and_venue",qb)):
                h,a=predict(model,r.home_team,r.away_team,neutral=name!="control" and str(r.location).lower()=="neutral")
                rows[name].append(dict(game_id=r.game_id,season=int(season),week=int(week),pred_home=h,pred_away=a,margin_error=h-a-r.home_score+r.away_score,total_error=h+a-r.home_score-r.away_score,home_error=h-r.home_score,away_error=a-r.away_score,market_margin_error=b.market_margin_error,market_total_error=b.market_total_error))
    frames={k:pd.DataFrame(v).set_index("game_id") for k,v in rows.items()}
    frames["qb_and_venue"].reset_index().to_parquet(out/"nfl_qb_forecasts.parquet",index=False)
    def paired(a,b):
        results={}
        for metric in ("margin_error","total_error"):
            delta=a[metric].abs()-b[metric].abs()
            blocks=pd.DataFrame({"d":delta,"season":a.season,"week":a.week}).groupby(["season","week"]).d.agg(["sum","count"]).to_numpy()
            rng=np.random.default_rng(647)
            indices=rng.integers(0,len(blocks),(2000,len(blocks)))
            samples=blocks[indices].sum(axis=1)
            ci=np.quantile(samples[:,0]/samples[:,1],[.025,.975])
            results[metric]={"mae_delta":float(delta.mean()),"weekly_block_bootstrap_95":[float(x) for x in ci]}
        return results
    report={"kind":"paired exploratory QB history ablation","models":{k:summarize(v) for k,v in frames.items()},"venue_vs_control":paired(frames["venue"],frames["control"]),"qb_vs_venue":paired(frames["qb_and_venue"],frames["venue"]),"limitations":["Last observed QB proxy, not confirmed historical starter","Retrospective venue field not timestamp certified","Weekly bootstrap approximate; seasons already inspected, no independent holdout"]}
    (out/"nfl_qb_replay.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__": main()
