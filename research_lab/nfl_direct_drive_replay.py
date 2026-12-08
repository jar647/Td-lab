"""Research direct NFL score forecast from audited drive volume and scoring rates.
Not a generative possession simulator; this tests the conditional score means first.
"""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.nfl_drive_scoring_audit import norm
from research_lab.rolling_baseline import summarize

def fit_rate(p,field,exposure,penalty,qb=False):
    teams=sorted(set(p.team)|set(p.opp));ti={t:i for i,t in enumerate(teams)}
    qbs=sorted(set(p.qb.dropna().astype(str))) if qb else []
    qi={q:i for i,q in enumerate(qbs)}
    n=len(teams);d=2+2*n+len(qbs)
    x=np.zeros((len(p),d));x[:,0]=1;x[:,1]=p.venue
    for i,r in enumerate(p.itertuples(index=False)):
        x[i,2+ti[r.team]]=1;x[i,2+n+ti[r.opp]]=1
        if qb and str(r.qb) in qi:x[i,2+2*n+qi[str(r.qb)]]=1
    e=p[exposure].to_numpy(float) if exposure else np.ones(len(p))
    w=p.w.to_numpy(float)*e
    y=p[field].to_numpy(float)/e
    reg=np.full(d,penalty,dtype=float);reg[0]=1e-6
    beta=np.linalg.solve(x.T@(w[:,None]*x)+np.diag(reg),x.T@(w*y))
    def predict(t,o,v,q=None):
        y=beta[0]+beta[1]*v
        if t in ti:y+=beta[2+ti[t]]
        if o in ti:y+=beta[2+n+ti[o]]
        if q in qi:y+=beta[2+2*n+qi[q]]
        return float(y)
    return predict

def main():
    root=Path("research_lab/local")
    audit=json.loads((root/"nfl_drive_scoring_audit.json").read_text())
    if audit["coverage"]<.98 or audit["unclassified_share"]>.01:raise ValueError("Drive audit not approved")
    p=pd.read_parquet(root/"nfl_drive_scoring_audit.parquet")
    g=pd.read_parquet(root/"nfl_games.parquet")
    q=pd.read_parquet(root/"nfl_qb_forecasts.parquet")
    bad=set(p.loc[p.unclassified_points.ne(0),"game_id"])
    p=p[~p.game_id.isin(bad)].copy()
    if len(p)<.95*2*len(g):raise ValueError("Insufficient classified history")
    g["week"]=g.game_id.str.extract(r"^\d{4}_(\d{2})_")[0].astype(int)
    g["gameday"]=pd.to_datetime(g.gameday)
    sides=[]
    for side,other,venue in [("home","away",.5),("away","home",-.5)]:
        t=g[["game_id","week","gameday","location",side+"_team",side+"_qb_id"]].rename(columns={side+"_team":"team",side+"_qb_id":"qb"})
        t["team"]=t.team.map(norm);t["venue"]=np.where(t.location.astype(str).str.lower().eq("neutral"),0.,venue)
        sides.append(t.drop(columns="location"))
    p=p.drop(columns="gameday").merge(pd.concat(sides),on=["game_id","team"],validate="one_to_one")
    q=q.merge(g[["game_id","gameday","home_team","away_team","home_score","away_score","location"]],on="game_id",validate="one_to_one")
    rows=[]
    for (season,week),batch in q.groupby(["season","week"],sort=True):
        cutoff=batch.gameday.min()
        past=p[(p.gameday<cutoff)&(((p.season==season)&(p.week<week))|(p.season==season-1))].copy()
        if past.empty:continue
        if set(past.game_id)&set(batch.game_id):raise ValueError("Target leakage")
        past["w"]=np.where(past.season==season,.97**(week-1-past.week),.25)
        latest=past.dropna(subset=["qb"]).sort_values(["gameday","game_id"]).groupby("team").qb.last().astype(str).to_dict()
        # Fixed shrinkage: pace/nonoffensive points in game units; efficiency
        # weighted by actual prior drives. No target QB or odds features.
        pace=fit_rate(past,"drives",None,8)
        offense=fit_rate(past,"offensive_drive_points","drives",80,True)
        nonoff=fit_rate(past,"nonoffensive_points",None,20)
        for r in batch.itertuples(index=False):
            h,a=norm(r.home_team),norm(r.away_team)
            v=0. if str(r.location).lower()=="neutral" else .5
            hd=np.clip(pace(h,a,v),6,18);ad=np.clip(pace(a,h,-v),6,18)
            # Share game pace while permitting a small expected possession gap.
            common=(hd+ad)/2;hd=common+np.clip(hd-common,-1,1);ad=common+np.clip(ad-common,-1,1)
            he=np.clip(offense(h,a,v,latest.get(h)),.3,4.5);ae=np.clip(offense(a,h,-v,latest.get(a)),.3,4.5)
            direct=np.array([hd*he+np.clip(nonoff(h,a,v),0,5),ad*ae+np.clip(nonoff(a,h,-v),0,5)])
            center=np.array([r.pred_home,r.pred_away]);actual=np.array([r.home_score,r.away_score])
            rec={"game_id":r.game_id,"season":int(season),"week":int(week)}
            for k,pred in [("control",center),("direct",direct),("fixed_half_blend",(center+direct)/2)]:
                if not np.isfinite(pred).all():raise ValueError("Invalid forecast")
                x,y=pred-actual
                rec[k]={"home_error":float(x),"away_error":float(y),"margin_error":float(x-y),"total_error":float(x+y),"market_margin_error":r.market_margin_error,"market_total_error":r.market_total_error}
            rows.append(rec)
    if len(rows)<.95*len(q):raise ValueError("Insufficient paired coverage")
    def frame(k):return pd.DataFrame([{**{x:r[x] for x in ("game_id","season","week")},**r[k]} for r in rows])
    base=frame("control")
    def paired(k,m):
        d=frame(k)[m].abs()-base[m].abs()
        blocks=pd.DataFrame({"d":d,"season":base.season,"week":base.week}).groupby(["season","week"]).d.agg(["sum","count"]).to_numpy()
        rng=np.random.default_rng(647)
        z=blocks[rng.integers(0,len(blocks),(3000,len(blocks)))].sum(axis=1)
        return {"mae_delta":float(d.mean()),"weekly_block_95":[float(x) for x in np.quantile(z[:,0]/z[:,1],[.025,.975])]}
    names=("control","direct","fixed_half_blend")
    report={"games":len(rows),"models":{k:summarize(frame(k)) for k in names},"paired_vs_control":{k:{m:paired(k,m) for m in ("margin_error","total_error")} for k in names[1:]},"limitations":["Direct conditional scoring means, not yet a generative drive simulator","QB proxy from last prior observed game, no confirmed injury snapshots","Fixed shrinkage, clipping and half blend chosen for exploratory comparison; no independent holdout","Audited scrimmage-drive denominator excludes drives without run/pass"]}
    (root/"nfl_direct_drive_replay.json").write_text(json.dumps({**report,"rows":rows},indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__":main()
