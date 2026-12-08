"""Paired historical comparison with the exact published score baseline functions.
The full production context and its availability inputs are not reconstructed.
"""
import hashlib
import json
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.nfl_production_replay import load_score_functions

def compare(root):
    source=Path("game_picks.py").read_bytes()
    blob=hashlib.sha1(b"blob "+str(len(source)).encode()+b"\0"+source).hexdigest()
    if blob!="27f8dc364ca90331b5d7cc6f48c50f2b1eefa23a":
        raise ValueError("Published score baseline source changed; review comparison provenance")
    rates,project=load_score_functions()
    g=pd.read_parquet(root/"nfl_games.parquet")
    g.gameday=pd.to_datetime(g.gameday)
    g["week"]=g.game_id.str.extract(r"^\d{4}_(\d{2})_")[0].astype(int)
    raw=json.loads((root/"nfl_regulation_anchor_replay.json").read_text())["rows"]
    candidates={r["game_id"]:r for r in raw}
    corrected=root/"nfl_total_residual_replay.json"
    names=["script","regulation","regulation_bias"]
    if corrected.exists():
        latest=json.loads(corrected.read_text())["rows"]
        index={r["game_id"]:r for r in latest}
        if len(index)!=len(latest) or set(index)!=set(candidates):raise ValueError("Corrected replay identity mismatch")
        for gid,r in candidates.items():
            z=index[gid]
            if (r["season"],r["week"])!=(z["season"],z["week"]):raise ValueError("Corrected replay metadata mismatch")
            r["total_residual"]=z["score"]
        names.append("total_residual")
    if len(candidates)!=len(raw):raise ValueError("Duplicate candidate forecasts")
    rows=[]
    for (season,week),batch in g.groupby(["season","week"],sort=True):
        prior=g[(g.season==season)&(g.week<week)&(g.gameday<batch.gameday.min())]
        for r in batch.itertuples(index=False):
            if r.game_id not in candidates:continue
            if r.game_id in set(prior.game_id):raise ValueError("Target leakage")
            h,a=project(rates(prior,r.home_team),rates(prior,r.away_team))
            c=candidates[r.game_id]
            if (c["season"],c["week"])!=(season,week):raise ValueError("Inconsistent game identity")
            actual_margin=r.home_score-r.away_score
            actual_total=r.home_score+r.away_score
            rows.append({"game_id":r.game_id,"season":int(season),"week":int(week),"published":{"margin_error":h-a-actual_margin,"total_error":h+a-actual_total,"home_error":h-r.home_score,"away_error":a-r.away_score},"regulation":c["regulation"],"regulation_bias":c["regulation_bias"],"script":c["control"],**({"total_residual":c["total_residual"]} if "total_residual" in c else {})})
    if len(rows)!=len(raw) or len(rows)<1900:raise ValueError("Incomplete common game coverage")
    def comparison(name,k):
        a=np.asarray([r["published"][k] for r in rows],float)
        b=np.asarray([r[name][k] for r in rows],float)
        if not np.isfinite(a).all() or not np.isfinite(b).all():raise ValueError("Nonfinite forecast")
        delta=np.abs(b)-np.abs(a)
        blocks=pd.DataFrame({"delta":delta,"season":[r["season"] for r in rows],"week":[r["week"] for r in rows]}).groupby(["season","week"]).delta.agg(["sum","count"]).to_numpy()
        q=blocks[np.random.default_rng(647).integers(0,len(blocks),(3000,len(blocks)))].sum(axis=1)
        return {"published_mae":float(np.abs(a).mean()),"candidate_mae":float(np.abs(b).mean()),"published_bias":float(a.mean()),"candidate_bias":float(b.mean()),"delta":float(delta.mean()),"weekly_block_95":np.quantile(q[:,0]/q[:,1],[.025,.975]).tolist()}
    return {"games":len(rows),"published_source_blob":blob,"comparisons":{name:{k:comparison(name,k) for k in ("margin_error","total_error","home_error","away_error")} for name in names},"limitations":["Exact published score baseline functions, not full live availability/context or player engine","Same completed historical games, earlier dates and weeks only; no certified historical availability timestamps","Retrospective, not independent prospective validation","Point errors only; published baseline probabilities are not reconstructed here"]}

def main():
    root=Path("research_lab/local")
    report=compare(root)
    (root/"nfl_live_baseline_comparison.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__":main()
