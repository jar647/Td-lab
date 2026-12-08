"""Compare separated offensive and nonoffensive scoring features on prior-only forecasts."""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.nfl_drive_scoring_audit import norm
from research_lab.rolling_baseline import summarize

FEATURES=("pace","offensive_efficiency","nonoffensive_scoring","combined_efficiency")
MODELS={"control":(),"pace":(0,),"combined_proxy":(0,3),"offensive_only":(0,1),"separated":(0,1,2)}

def features(past,home,away):
    """Shrink team rates against league prior; no target observations."""
    p=past.copy()
    cols=["drives","opponent_drives","offensive_drive_points","allowed_offensive_drive_points","nonoffensive_points","allowed_nonoffensive_points"]
    p[cols]=p[cols].mul(p.w,axis=0)
    sums=p.groupby("team")[cols+["w"]].sum()
    lg=p[cols+["w"]].sum()
    pace=lg.drives/lg.w
    off=lg.offensive_drive_points/lg.drives
    non=lg.nonoffensive_points/lg.w
    def rates(t):
        if t not in sums.index:return pace,pace,off,off,non,non
        s=sums.loc[t]
        return ((s.drives+4*pace)/(s.w+4),(s.opponent_drives+4*pace)/(s.w+4),
                (s.offensive_drive_points+4*pace*off)/(s.drives+4*pace),
                (s.allowed_offensive_drive_points+4*pace*off)/(s.opponent_drives+4*pace),
                (s.nonoffensive_points+8*non)/(s.w+8),
                (s.allowed_nonoffensive_points+8*non)/(s.w+8))
    def side(t,o):
        d,_,e,_,n,_=rates(t);_,od,_,oe,_,on=rates(o)
        pace_delta=(d+od)/2-pace
        efficiency_delta=(e+oe)/2-off
        non_delta=(n+on)/2-non
        return [pace_delta*(off+non/pace),efficiency_delta*pace,non_delta,efficiency_delta*pace+non_delta]
    x=np.array([side(home,away),side(away,home)])
    if not np.isfinite(x).all():raise ValueError("Invalid prior drive features")
    return x

def main():
    root=Path("research_lab/local")
    audit=json.loads((root/"nfl_drive_scoring_audit.json").read_text())
    if audit["coverage"]<.98 or audit["unclassified_share"]>.01:raise ValueError("Drive audit not approved")
    f=pd.read_parquet(root/"nfl_drive_scoring_audit.parquet")
    g=pd.read_parquet(root/"nfl_games.parquet")
    q=pd.read_parquet(root/"nfl_qb_forecasts.parquet")
    g["gameday"]=pd.to_datetime(g.gameday)
    f["gameday"]=pd.to_datetime(f.gameday)
    f["week"]=f.game_id.str.extract(r"^\d{4}_(\d{2})_")[0].astype(int)
    # Quarantine both sides when either side has unresolved scoring.
    bad=set(f.loc[f.unclassified_points.ne(0),"game_id"])
    f=f[~f.game_id.isin(bad)].copy()
    opp=f[["game_id","team","nonoffensive_points"]].rename(columns={"team":"opp","nonoffensive_points":"allowed_nonoffensive_points"})
    f=f.merge(opp,on=["game_id","opp"],validate="one_to_one")
    if f.duplicated(["game_id","team"]).any() or not f.groupby("game_id").size().eq(2).all():raise ValueError("Unpaired audited scores")
    if len(f)<.95*2*len(g):raise ValueError("Insufficient fully classified game coverage")
    q=q.merge(g[["game_id","gameday","home_team","away_team","home_score","away_score"]],on="game_id",validate="one_to_one")
    history=[];rows=[]
    for (season,week),batch in q.groupby(["season","week"],sort=True):
        cutoff=batch.gameday.min()
        past=f[(f.gameday<cutoff)&(((f.season==season)&(f.week<week))|(f.season==season-1))].copy()
        if past.empty:continue
        if set(past.game_id)&set(batch.game_id):raise ValueError("Target scoring leakage")
        past["w"]=np.where(past.season==season,1.,.25)
        prior=[r for r in history if r[0]<cutoff and (r[1]<season or (r[1]==season and r[2]<week))]
        coeff={}
        for name,indices in MODELS.items():
            n=len(indices);beta=np.zeros(n)
            if n and len(prior)>=400:
                x=np.asarray([r[3] for r in prior])[:,list(indices)]
                y=np.asarray([r[4] for r in prior])
                beta=np.linalg.solve(x.T@x+25*np.eye(n),x.T@y)
            coeff[name]=beta
        for r in batch.itertuples(index=False):
            x=features(past,norm(r.home_team),norm(r.away_team))
            center=np.array([r.pred_home,r.pred_away]);actual=np.array([r.home_score,r.away_score])
            rec={"game_id":r.game_id,"season":int(season),"week":int(week)}
            for name,indices in MODELS.items():
                adj=np.clip(x[:,list(indices)]@coeff[name],-5,5) if indices else np.zeros(2)
                h,a=np.maximum(0,center+adj)-actual
                rec[name]={"home_error":float(h),"away_error":float(a),"margin_error":float(h-a),"total_error":float(h+a),"market_margin_error":r.market_margin_error,"market_total_error":r.market_total_error}
            rows.append(rec)
            for xx,yy in zip(x,actual-center):history.append((r.gameday,season,week,xx,float(yy)))
    if len(rows)<.95*len(q):raise ValueError("Insufficient matched forecast coverage")
    def frame(name,subset):
        return pd.DataFrame([{**{k:r[k] for k in ("game_id","season","week")},**r[name]} for r in subset])
    def paired(name,metric):
        a=frame(name,rows);b=frame("control",rows)
        d=a[metric].abs()-b[metric].abs()
        blocks=pd.DataFrame({"d":d,"season":a.season,"week":a.week}).groupby(["season","week"]).d.agg(["sum","count"]).to_numpy()
        rng=np.random.default_rng(647);z=blocks[rng.integers(0,len(blocks),(3000,len(blocks)))].sum(axis=1)
        return {"mae_delta":float(d.mean()),"weekly_block_95":[float(v) for v in np.quantile(z[:,0]/z[:,1],[.025,.975])]}
    report={"games":len(rows),"fully_classified_history_games":len(f)//2,"models":{n:summarize(frame(n,rows)) for n in MODELS},"paired_vs_control":{n:{k:paired(n,k) for k in ("margin_error","total_error")} for n in MODELS if n!="control"},"limitations":["Prior-only audited drive aggregates; not a play-by-play generative simulator","Nonoffensive points grouped together, not separated into individual special teams and defensive mechanisms","Exploratory retrospective seasons; no independent temporal holdout","Residual ridge corrections tested rather than blindly added to base team ratings"]}
    (root/"nfl_offensive_drive_replay.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__":main()
