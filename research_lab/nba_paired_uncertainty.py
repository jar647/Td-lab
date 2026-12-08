"""Exploratory replication, not untouched temporal holdout."""
import json
import sys
from pathlib import Path
import numpy as np
import pandas as pd

def delta(rows,group,a,b):
    f=pd.DataFrame(rows)
    if not len(f):raise ValueError("Empty comparison")
    f["difference"]=f[b].abs()-f[a].abs()
    groups=f.groupby(["season",group]).difference.agg(["sum","count"])
    rng=np.random.default_rng(647)
    sums=np.zeros((3000,2))
    # Resample whole games within seasons, preserving player dependence.
    for _,g in groups.groupby(level=0):
        v=g.to_numpy(dtype=float)
        sums+=v[rng.integers(0,len(v),(len(sums),len(v)))].sum(axis=1)
    draws=sums[:,0]/sums[:,1]
    return {"observations":len(f),"games":len(groups),"mae_delta":float(f.difference.mean()),"game_cluster_95":[float(x) for x in np.quantile(draws,[.025,.975])]}

def probability_delta(rows,control,candidate,metric):
    f=pd.DataFrame(rows).copy()
    if not len(f):raise ValueError("Empty probability comparison")
    if not f.outcome.isin([0,1]).all():raise ValueError("Invalid outcome")
    for k in (control,candidate):
        if not f[k].between(0,1).all():raise ValueError("Invalid probability")
        p=f[k].clip(1e-9,1-1e-9)
        y=f.outcome
        f[k+"_loss"]=(p-y)**2 if metric=="brier" else -(y*np.log(p)+(1-y)*np.log1p(-p))
    result=delta(f.to_dict("records"),"game",control+"_loss",candidate+"_loss")
    result["mean_loss_delta"]=result.pop("mae_delta")
    return result

def main():
    root=Path("research_lab/local")
    if "--validation" in sys.argv:
        v=json.loads((root/"nba_player_archive_replay_validation.json").read_text())
        if v["sampleMode"]!="validation" or v["requested"]!=294 or len(set(v["selectedGameIds"]))!=294:raise ValueError("Invalid frozen validation sample")
        out={}
        for name,rows_key,prefix,control in [("starterFirst","candidateRows","candidate_",""),("reboundOnly","reboundRoleRows","reboundRole_","candidate_")]:
            rows=v[rows_key];games=v[rows_key.replace("Rows","Games")]
            out[name]={"player":{k:delta(rows,"game",control+k,prefix+k) for k in ("minutes","points","rebounds","assists")},"game":{k:delta(games,"id","control"+k.capitalize(),k) for k in ("margin","total")}}
        probs=v["probabilityRows"]
        if len(probs)!=15*len(v["reboundRoleRows"]) or pd.DataFrame(probs)[["game","player","market","line"]].duplicated().any():raise ValueError("Invalid validation probabilities")
        out["reboundOnly"]["probability"]={k:{metric:probability_delta([r for r in probs if r["market"]==k],"control","candidate",metric) for metric in ("brier","logloss")} for k in ("points","rebounds","assists")}
        report={"comparison":out,"requested":v["requested"],"successful":v["successful"],"limitations":["Frozen candidate and disjoint player-replay target games, not an independent temporal holdout","Approved archive seasons only; historical lineups inferred","Game-cluster bootstrap does not capture all temporal dependence"]}
        (root/"nba_validation_uncertainty.json").write_text(json.dumps(report,indent=2));print(json.dumps(report,indent=2));return
    samples={k:json.loads((root/("nba_player_archive_replay"+("_extension" if k=="extension" else "")+".json")).read_text()) for k in ("original","extension")}
    if set(samples["original"]["selectedGameIds"])&set(samples["extension"]["selectedGameIds"]):raise ValueError("Samples overlap")
    report={}
    for label,models in [*samples.items(),("pooled",{k:samples["original"][k]+samples["extension"][k] for k in ("candidateRows","roleRows","recencyRows","allocationRows","reboundRoleRows","candidateGames","roleGames","recencyGames","allocationGames","reboundRoleGames","probabilityRows")})]:
        comparisons={}
        for name,key,prefix,control in [("starterFirst","candidateRows","candidate_",""),("roleRates","roleRows","role_","candidate_"),("recency","recencyRows","recency_","candidate_"),("allocation","allocationRows","allocation_","candidate_"),("reboundOnly","reboundRoleRows","reboundRole_","candidate_")]:
            rows=models[key]
            games=models[key.replace("Rows","Games")]
            comparisons[name]={"player":{k:delta(rows,"game",control+k,prefix+k) for k in ("minutes","points","rebounds","assists")},"game":{k:delta(games,"id","control"+k.capitalize(),k) for k in ("margin","total")}}
        probs=models["probabilityRows"]
        if len(probs)!=15*len(models["reboundRoleRows"]):raise ValueError("Incomplete matched probability rows")
        keys=pd.DataFrame(probs)[["game","player","market","line"]]
        if keys.duplicated().any():raise ValueError("Duplicate probability evaluations")
        comparisons["reboundOnly"]["probability"]={k:{metric:probability_delta([r for r in probs if r["market"]==k],"control","candidate",metric) for metric in ("brier","logloss")} for k in ("points","rebounds","assists")}
        report[label]=comparisons
    output={"comparisons":report,"limitations":["Nonoverlapping target games, but shared historical seasons and training histories; exploratory replication only","Bootstrap game-cluster intervals approximate; temporal dependence across games and multiple comparisons not corrected","Negative MAE or probability loss delta favors candidate; fixed threshold evaluations are correlated within games"]}
    (root/"nba_paired_uncertainty.json").write_text(json.dumps(output,indent=2))
    print(json.dumps(output,indent=2))
if __name__=="__main__":main()
