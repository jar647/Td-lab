"""Post-process completed immutable research artifacts; no new model tuning."""
import json
from pathlib import Path
import numpy as np
import pandas as pd

METRICS=("energy","win_brier","win_logloss","margin_brier","total_brier","team_total_brier","margin_error","total_error","home_error","away_error")

def compare(generative,script):
    if len({r["game_id"] for r in generative})!=len(generative) or len({r["game_id"] for r in script})!=len(script):raise ValueError("Duplicate forecast identities")
    lookup={r["game_id"]:r for r in script}
    rows=[]
    for r in generative:
        s=lookup.get(r["game_id"])
        if s is None:continue
        if (r["season"],r["week"])!=(s["season"],s["week"]):raise ValueError("Inconsistent game identity")
        rows.append({"season":r["season"],"week":r["week"],"control":r["control"],"overtime":r["overtime_anchor"],"script":s["score"]})
    if len(rows)<1900:raise ValueError("Insufficient shared replay coverage")
    result={}
    for name in ("control","overtime"):
        result[name]={}
        for metric in METRICS:
            a=np.asarray([r[name][metric] for r in rows],float)
            b=np.asarray([r["script"][metric] for r in rows],float)
            if not np.isfinite(a).all() or not np.isfinite(b).all():raise ValueError("Nonfinite forecast score")
            error=metric.endswith("_error")
            d=np.abs(b)-np.abs(a) if error else b-a
            blocks=pd.DataFrame({"d":d,"season":[r["season"] for r in rows],"week":[r["week"] for r in rows]}).groupby(["season","week"]).d.agg(["sum","count"]).to_numpy()
            rng=np.random.default_rng(647)
            q=blocks[rng.integers(0,len(blocks),(3000,len(blocks)))].sum(axis=1)
            result[name][metric]={"control":float(np.abs(a).mean() if error else a.mean()),"script":float(np.abs(b).mean() if error else b.mean()),"delta":float(d.mean()),"weekly_block_95":np.quantile(q[:,0]/q[:,1],[.025,.975]).tolist()}
            if error:result[name][metric].update(control_bias=float(a.mean()),script_bias=float(b.mean()))
    return {"matched_games":len(rows),"generative_games":len(generative),"script_games":len(script),"paired":result,"limitations":["Previously studied seasons; exploratory paired comparison, not independent temporal holdout","Same game IDs and prior-only forecast windows; differing RNG sequences between engines","Negative deltas favor sequential script model; intervals do not correct for multiple comparisons"]}

def main():
    root=Path("research_lab/local")
    g=json.loads((root/"nfl_generative_drive_replay.json").read_text())
    s=json.loads((root/"nfl_script_replay.json").read_text())
    report=compare(g["rows"],s["rows"])
    corrected=root/"nfl_regulation_anchor_replay.json"
    if corrected.exists():
        rows=json.loads(corrected.read_text())["rows"]
        if set(r["game_id"] for r in rows)!=set(r["game_id"] for r in s["rows"]):raise ValueError("Corrected and original shared replay coverage mismatch")
        report["regulation_candidates"]={name:compare(g["rows"],[{"game_id":r["game_id"],"season":r["season"],"week":r["week"],"score":r[name]} for r in rows]) for name in ("regulation","regulation_bias")}
        report["limitations"].append("Regulation corrections were selected using this same historical sample; no independent confirmation. Compare to previous controls on identical games; workload nonregression still required.")
    (root/"nfl_script_score_comparison.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__":main()
