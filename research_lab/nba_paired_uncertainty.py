"""Exploratory replication, not untouched temporal holdout."""
import json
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

def main():
    root=Path("research_lab/local")
    samples={k:json.loads((root/("nba_player_archive_replay"+("_extension" if k=="extension" else "")+".json")).read_text()) for k in ("original","extension")}
    if set(samples["original"]["selectedGameIds"])&set(samples["extension"]["selectedGameIds"]):raise ValueError("Samples overlap")
    report={}
    for label,models in [*samples.items(),("pooled",{k:samples["original"][k]+samples["extension"][k] for k in ("candidateRows","roleRows","recencyRows","allocationRows","reboundRoleRows","candidateGames","roleGames","recencyGames","allocationGames","reboundRoleGames")})]:
        comparisons={}
        for name,key,prefix,control in [("starterFirst","candidateRows","candidate_",""),("roleRates","roleRows","role_","candidate_"),("recency","recencyRows","recency_","candidate_"),("allocation","allocationRows","allocation_","candidate_"),("reboundOnly","reboundRoleRows","reboundRole_","candidate_")]:
            rows=models[key]
            games=models[key.replace("Rows","Games")]
            comparisons[name]={"player":{k:delta(rows,"game",control+k,prefix+k) for k in ("minutes","points","rebounds","assists")},"game":{k:delta(games,"id","control"+k.capitalize(),k) for k in ("margin","total")}}
        report[label]=comparisons
    output={"comparisons":report,"limitations":["Nonoverlapping target games, but shared historical seasons and training histories; exploratory replication only","Bootstrap game-cluster intervals approximate; temporal dependence across games and multiple comparisons not corrected","Negative MAE delta favors candidate"]}
    (root/"nba_paired_uncertainty.json").write_text(json.dumps(output,indent=2))
    print(json.dumps(output,indent=2))
if __name__=="__main__":main()
