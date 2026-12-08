"""Research-only player opportunity bridge; no change to live prop rankings.

Pass-type drives contain sacks and other plays that are not official pass
attempts. Convert with prior observed ratios; reserve unknown/other players.
"""
import numpy as np
import pandas as pd

EVENTS=("attempts","carries","targets","receptions")
def build_evidence(players,drives,team):
    p=players[players.team==team].copy()
    d=drives[drives.team==team].copy()
    common=set(p.game_id)&set(d.game_id)
    p=p[p.game_id.isin(common)]
    d=d[d.game_id.isin(common)]
    recent=p[["game_id","gameday"]].drop_duplicates().sort_values(["gameday","game_id"]).game_id.tail(8).tolist()
    if len(recent)<4:return None
    p=p[p.game_id.isin(recent)].copy()
    d=d[d.game_id.isin(recent)]
    # Denominators include all observed players, not only the named cohort.
    p["w"]=np.where(p.game_id.isin(recent[-4:]),2.,1.)
    d=d.assign(w=np.where(d.game_id.isin(recent[-4:]),2.,1.))
    totals=p[list(EVENTS)].mul(p.w,axis=0).sum()
    play_totals=d[["pass_plays","run_plays"]].mul(d.w,axis=0).sum()
    if min(totals.attempts,totals.carries,totals.targets,play_totals.pass_plays,play_totals.run_plays)<=0:return None
    # This is an empirical bridge, not exact equivalence between provider play and official stats.
    if totals.receptions>totals.targets or totals.targets>totals.attempts:return None
    ids=set(p.loc[p.game_id.isin(recent[-4:]),"player_id"])
    ids=sorted(str(pid) for pid in ids if p[p.player_id==pid].game_id.nunique()>=3)
    if not ids:return None
    p["player_id"]=p.player_id.astype(str)
    counts=p.groupby("player_id").apply(lambda x:x[list(EVENTS)].mul(x.w,axis=0).sum(),include_groups=False).reindex(ids).fillna(0)
    def share(k):
        v=counts[k].to_numpy(float)/float(totals[k])
        residual=1-v.sum()
        if residual< -1e-8:raise ValueError("Named shares exceed team budget")
        z=np.append(v,max(0.,residual));return z/z.sum()
    catch=(counts.receptions.to_numpy(float)+8*float(totals.receptions/totals.targets))/(counts.targets.to_numpy(float)+8)
    remaining_targets=float(totals.targets-counts.targets.sum());remaining_rec=float(totals.receptions-counts.receptions.sum())
    other=(remaining_rec+8*float(totals.receptions/totals.targets))/(remaining_targets+8)
    return {"ids":ids,"attempt_ratio":float(np.clip(totals.attempts/play_totals.pass_plays,0,1)),"carry_ratio":float(np.clip(totals.carries/play_totals.run_plays,0,1)),"target_ratio":float(totals.targets/totals.attempts),"attempt_share":share("attempts"),"carry_share":share("carries"),"target_share":share("targets"),"catch_rate":np.clip(np.append(catch,other),0,1)}

def allocate(plays,evidence,seed=6472026):
    """Each row is a single aligned regulation game trial (run, pass-type)."""
    plays=np.asarray(plays)
    if plays.ndim!=2 or plays.shape[1]!=2 or (plays<0).any() or not np.issubdtype(plays.dtype,np.integer):raise ValueError("Invalid team play budget")
    rng=np.random.default_rng(seed)
    attempts=rng.binomial(plays[:,1],evidence["attempt_ratio"])
    carries=rng.binomial(plays[:,0],evidence["carry_ratio"])
    targets=rng.binomial(attempts,evidence["target_ratio"])
    def distribute(count,share):
        out=np.zeros((len(count),len(share)),dtype=int)
        for n in np.unique(count):
            mask=count==n
            out[mask]=rng.multinomial(int(n),share,size=int(mask.sum()))
        if not np.array_equal(out.sum(axis=1),count):raise ValueError("Allocation conservation")
        return out
    a=distribute(attempts,evidence["attempt_share"])
    c=distribute(carries,evidence["carry_share"])
    t=distribute(targets,evidence["target_share"])
    r=rng.binomial(t,evidence["catch_rate"])
    if (attempts>plays[:,1]).any() or (carries>plays[:,0]).any() or (targets>attempts).any() or (r>t).any():raise ValueError("Opportunity conservation")
    return {"attempts":a,"carries":c,"targets":t,"receptions":r}

def evaluate(plays_control,plays_script,evidence,actual,team,game,season):
    """Grade only matched observed participants, never assume missing rows are zeros."""
    control=allocate(plays_control,evidence);candidate=allocate(plays_script,evidence)
    rows=[]
    indexed=actual[actual.team==team].set_index("player_id")
    for i,pid in enumerate(evidence["ids"]):
        if pid not in indexed.index:continue
        r=indexed.loc[pid]
        if r.position=="QB":markets=("attempts","carries")
        elif r.position in ("RB","WR","TE"):markets=("carries","targets","receptions")
        else:continue
        for k in markets:
            y=int(r[k])
            rows.append({"game":game,"season":int(season),"team":team,"player":pid,"market":k,"control":float(control[k][:,i].mean()-y),"script":float(candidate[k][:,i].mean()-y)})
    return rows
