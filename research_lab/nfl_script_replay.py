"""Prior-only NFL score-script workload replay. Team opportunities, not player props."""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.nfl_generative_drive_replay import VALUES,COLS,team_rates,tilt,overtime
from research_lab.nfl_drive_scoring_audit import norm
from research_lab.nfl_joint_score_replay import scores
from research_lab.nfl_player_workload_bridge import build_evidence,evaluate

PHASES=("first_half","third","fourth")
STATES=("trail8","within7","lead8")

def pools(t):
    """Preserve observed joint run/pass workload conditional on scoring result."""
    out={}
    for keys in [("points",),("phase","points"),("phase","state","points")]:
        for key,g in t.groupby(list(keys)):
            key=key if isinstance(key,tuple) else (key,)
            a=g[["run_plays","pass_plays"]].to_numpy(int)
            if (a<0).any():raise ValueError("Negative workload")
            w=np.where(g.current_season,1.,.25)
            c=np.cumsum(w/w.sum());c[-1]=1.
            out[key]=(a,c)
    return out

def workload(table,phase,state,points,u,conditioned):
    result=np.zeros((len(points),2),dtype=int)
    for j,ph in enumerate(PHASES):
        for k,st in enumerate(STATES):
            for v in VALUES:
                ix=np.flatnonzero((phase==j)&(state==k)&(points==v))
                if not len(ix):continue
                keys=[(ph,st,int(v)),(ph,int(v)),(int(v),)] if conditioned else [(ph,int(v)),(int(v),)]
                key=next((key for key in keys if key in table and (len(table[key][0])>=20 or len(key)==1)),None)
                if key is None:raise ValueError("Missing legal workload template")
                a,c=table[key];result[ix]=a[np.searchsorted(c,u[ix],side="right").clip(max=len(c)-1)]
    return result

def simulate(reg,paired,table,home,away,center,season,n=1000,seed=6472026):
    if not 1000<=n<=100000:raise ValueError("Trial count")
    rng=np.random.default_rng(seed)
    weights=paired.w.to_numpy(float,copy=True);weights/=weights.sum()
    counts=(reg[COLS].to_numpy(float)*reg.w.to_numpy()[:,None]).sum(axis=0)
    league=counts/counts.sum()
    base=paired[["home_drives","away_drives"]].to_numpy(int)
    non=paired[["home_non","away_non"]].to_numpy(int)
    def avg(p):return float(np.average(p.drives,weights=p.w)) if len(p) else float(np.average(reg.drives,weights=reg.w))
    expected=np.mean([avg(reg[reg.team==t]) for t in (home,away)]+[avg(reg[reg.opp==t]) for t in (home,away)])
    delta=int(np.clip(np.rint(expected-avg(reg)),-2,2))
    base=np.clip(base+delta,3,30)
    ix=rng.choice(len(paired),n,p=weights)
    budget=base[ix];nonoff=non[ix]
    current=np.zeros((n,2),int);off=current.copy();seen=current.copy()
    neutral=np.zeros((n,2,2),int);script=neutral.copy()
    probs=[tilt(team_rates(reg,t,o,league),(center[i]-weights@non[:,i])/(weights@base[:,i])) for i,(t,o) in enumerate(((home,away),(away,home)))]
    # Approximate regulation clock by ordered drive slots, not actual drive durations.
    # Nonoffensive game-level points are assigned one random slot per team.
    total=budget.sum(axis=1)
    non_slot=(rng.random((n,2))*total[:,None]).astype(int)
    first=rng.integers(0,2,n)
    for slot in range(int(total.max())):
        live=np.flatnonzero(slot<total)
        current[live]+=nonoff[live]*(non_slot[live]==slot)
        wanted=(first[live]+slot)%2
        wanted=np.where(seen[live,wanted]<budget[live,wanted],wanted,1-wanted)
        for i in (0,1):
            ids=live[wanted==i]
            if not len(ids):continue
            phase=np.where(slot/total[ids]<.5,0,np.where(slot/total[ids]<.75,1,2))
            margin=current[ids,i]-current[ids,1-i]
            state=np.where(margin<=-8,0,np.where(margin>=8,2,1))
            points=rng.choice(VALUES,len(ids),p=probs[i])
            u=rng.random(len(ids))
            neutral[ids,i]+=workload(table,phase,state,points,u,False)
            script[ids,i]+=workload(table,phase,state,points,u,True)
            seen[ids,i]+=1;off[ids,i]+=points;current[ids,i]+=points
    if not np.array_equal(seen,budget) or not np.array_equal(current,off+nonoff):raise ValueError("Shared drive/score conservation")
    final=current.copy()
    overtime(final,probs,season,rng)
    return final,current,neutral,script

def main():
    root=Path("research_lab/local")
    t=pd.read_parquet(root/"nfl_drive_templates.parquet");t.gameday=pd.to_datetime(t.gameday)
    p=pd.read_parquet(root/"nfl_drive_outcomes.parquet");p.gameday=pd.to_datetime(p.gameday)
    reg_points=p.reg_nonoffensive_points+sum(int(v)*p["reg_n"+str(v)] for v in VALUES)
    regulation_scores=p.assign(reg_points=reg_points).pivot(index="game_id",columns="side",values="reg_points")
    non_ot=set(regulation_scores.index[regulation_scores.home.ne(regulation_scores.away)])
    players=pd.read_parquet(root/"nfl_player_archive.parquet")
    players["gameday"]=pd.to_datetime(players.gameday)
    players["player_id"]=players.player_id.astype(str)
    p=p.drop(columns=["drives","nonoffensive_points",*COLS]).rename(columns={"reg_"+k:k for k in ["drives","nonoffensive_points",*COLS]})
    g=pd.read_parquet(root/"nfl_games.parquet");g.gameday=pd.to_datetime(g.gameday)
    f=pd.read_parquet(root/"nfl_qb_forecasts.parquet").merge(g[["game_id","gameday","home_team","away_team","home_score","away_score"]],on="game_id",validate="one_to_one")
    observed=t.groupby(["game_id","team"])[["run_plays","pass_plays"]].sum()
    rows=[];player_rows=[];player_games=[]
    for (season,week),batch in f.groupby(["season","week"],sort=True):
        cutoff=batch.gameday.min()
        def prior(x):return x[(x.gameday<cutoff)&(((x.season==season)&(x.week<week))|(x.season==season-1))].copy()
        reg=prior(p);templates=prior(t)
        if set(templates.game_id)&set(batch.game_id):raise ValueError("Target leakage")
        if reg.game_id.nunique()<100 or len(templates)<2000:continue
        reg["w"]=np.where(reg.season==season,1.,.25);templates["current_season"]=templates.season==season
        table=pools(templates)
        earlier_players=prior(players)
        earlier_players=earlier_players[earlier_players.game_id.isin(non_ot)]
        earlier_drives=templates[templates.game_id.isin(non_ot)]
        evidence={team:build_evidence(earlier_players,earlier_drives,team) for team in reg.team.unique()}
        h=reg[reg.side=="home"][["game_id","drives","nonoffensive_points","w"]].rename(columns={"drives":"home_drives","nonoffensive_points":"home_non"})
        a=reg[reg.side=="away"][["game_id","drives","nonoffensive_points"]].rename(columns={"drives":"away_drives","nonoffensive_points":"away_non"})
        paired=h.merge(a,on="game_id",validate="one_to_one")
        for r in batch.itertuples(index=False):
            home,away=norm(r.home_team),norm(r.away_team)
            if (r.game_id,home) not in observed.index or (r.game_id,away) not in observed.index:continue
            actual=np.array([observed.loc[(r.game_id,team)].to_numpy(float) for team in (home,away)])
            final,regscore,neutral,script=simulate(reg,paired,table,home,away,np.array([r.pred_home,r.pred_away]),int(season))
            game={"game_id":r.game_id,"season":int(season),"week":int(week),"score":scores(final,np.array([r.home_score,r.away_score]),None,np.random.default_rng(647))}
            for name,draws in [("neutral",neutral),("script",script)]:
                e=draws.mean(axis=0)-actual
                game[name]={"run_mae":float(abs(e[:,0]).mean()),"pass_mae":float(abs(e[:,1]).mean()),"plays_mae":float(abs(e.sum(axis=1)).mean()),"run_bias":float(e[:,0].mean()),"pass_bias":float(e[:,1].mean())}
            rows.append(game)
            # Target overtime status is a grading-cohort condition only; team
            # forecasts above do not consume any target observed state.
            if r.game_id in non_ot:
                actual_players=players[players.game_id==r.game_id]
                matched=[]
                for i,team in enumerate((home,away)):
                    ev=evidence.get(team)
                    if ev is not None:
                        matched.extend(evaluate(neutral[:,i,:],script[:,i,:],ev,actual_players,team,r.game_id,season))
                if matched:
                    player_rows.extend(matched);player_games.append(r.game_id)
    if len(rows)<1900:raise ValueError("Insufficient script replay coverage")
    def comparison(k):
        d=np.array([r["script"][k]-r["neutral"][k] for r in rows])
        blocks=pd.DataFrame({"d":d,"season":[r["season"] for r in rows],"week":[r["week"] for r in rows]}).groupby(["season","week"]).d.agg(["sum","count"]).to_numpy()
        b=blocks[np.random.default_rng(647).integers(0,len(blocks),(3000,len(blocks)))].sum(axis=1)
        return {"neutral":float(np.mean([r["neutral"][k] for r in rows])),"script":float(np.mean([r["script"][k] for r in rows])),"delta":float(d.mean()),"weekly_block_95":np.quantile(b[:,0]/b[:,1],[.025,.975]).tolist()}
    report={"games":len(rows),"workload":{k:comparison(k) for k in ("run_mae","pass_mae","plays_mae","run_bias","pass_bias")},"score_metrics":{k:float(np.mean([r["score"][k] for r in rows])) for k in ("energy","win_brier","margin_brier","total_brier","team_total_brier")},"limitations":["Regulation workload only, not player-level projections or official pass attempts","State influences workload conditional on scoring outcome; no feedback from workload to scoring probabilities yet","Drive-slot clock and nonoffensive scoring timing proxies, not play clock","1,000 historical draws; previously inspected seasons, not independent holdout"]}
    if len(player_games)<.75*len(rows) or len(player_rows)<10000:raise ValueError("Insufficient player-workload replay coverage")
    from research_lab.nba_paired_uncertainty import delta
    report["player_workload"]={"games":len(player_games),"matched":len(player_rows),"markets":{},"limitations":["Regulation-only grading excludes actual overtime games after forecasting; prior bridge ratios trained on non-OT games","Matched observed participants only, no inferred zero-stat absences","Untracked allocation retained in residual bucket; no yards or TD allocation yet","State-neutral and script candidates share scores; no production prop engine comparison yet"]}
    for k in ("attempts","carries","targets","receptions"):
        a=[r for r in player_rows if r["market"]==k]
        report["player_workload"]["markets"][k]={"control_mae":float(np.mean([abs(r["control"]) for r in a])),"script_mae":float(np.mean([abs(r["script"]) for r in a])),"paired":delta(a,"game","control","script")}
    (root/"nfl_script_replay.json").write_text(json.dumps({**report,"rows":rows,"player_rows":player_rows},indent=2));print(json.dumps(report,indent=2))
if __name__=="__main__":main()
