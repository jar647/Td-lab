"""Research-only prior-week NFL play-by-play model. Public nflverse PBP, no current odds.
Run with local season parquet files: --pbp data/pbp_*.parquet --schedule schedules.csv.
Each game's target margin is used only after its entire week is forecast.
"""
import argparse
import json
from collections import defaultdict
import numpy as np
import pandas as pd
from spread_strength_candidate import metrics, ats_probabilities

COLS=['game_id','posteam','defteam','epa','success','pass_attempt','rush_attempt','qb_dropback','interception','fumble_lost']
FEATURES=['epa','success','pass_epa','rush_epa','turnover']

def summarize(p):
    p=p[COLS].copy(); p=p[p.posteam.notna() & p.defteam.notna() & p.epa.notna()]
    passes=p.qb_dropback.eq(1)|p.pass_attempt.eq(1); rushes=p.rush_attempt.eq(1)&~passes
    p=p[passes|rushes].copy(); p['pass_epa']=p.epa.where(passes); p['rush_epa']=p.epa.where(rushes)
    p['turnover']=(p.interception.fillna(0).eq(1)|p.fumble_lost.fillna(0).eq(1)).astype(float)
    return p.groupby(['game_id','posteam','defteam'],as_index=False)[FEATURES].mean()


def predict(schedule, team_games, half_life=5, penalty=12):
    schedule=schedule.sort_values(['season','week','game_id'])
    if schedule.game_id.duplicated().any(): raise ValueError('duplicate game IDs')
    if team_games.duplicated(['game_id','posteam','defteam']).any(): raise ValueError('duplicate team-game record')
    by_game={gid:g for gid,g in team_games.groupby('game_id')}
    # Finite, fixed priors: early season rates shrink toward an earlier league average.
    prior=np.array([0.,.45,0.,0.,.025]); decay=2**(-1/half_life)
    sums=defaultdict(lambda:np.zeros(5)); weights=defaultdict(lambda:np.zeros(5));
    league_sum=prior*10; league_w=np.ones(5)*10
    train_x=[]; train_y=[]; predictions=[]; previous_year=None
    for (season,week), games in schedule[schedule.game_type=='REG'].groupby(['season','week']):
        if season!=previous_year:
            if previous_year is not None:
                for k in sums: sums[k]*=.45; weights[k]*=.45
            previous_year=season
        for k in sums: sums[k]*=decay; weights[k]*=decay
        # Train using strictly earlier weeks, with stable feature scaling from past rows only.
        fit=None
        if len(train_y)>=300:
            X=np.asarray(train_x); y=np.asarray(train_y); mu=X.mean(axis=0); sd=np.maximum(X.std(axis=0),1e-6)
            Z=np.column_stack([np.ones(len(X)),(X-mu)/sd]); reg=np.eye(Z.shape[1])*penalty; reg[0,0]=1e-8
            fit=(mu,sd,np.linalg.solve(Z.T@Z+reg,Z.T@y))
        league=league_sum/league_w
        def rating(team,side):
            k=(team,side); return (sums[k]+league*3)/(weights[k]+3)
        updates=[]
        for r in games.itertuples(index=False):
            h,a=r.home_team,r.away_team; ho,hd=rating(h,'off'),rating(h,'def'); ao,ad=rating(a,'off'),rating(a,'def')
            # DEF is opponent production allowed: a stronger defense has lower EPA allowed.
            rest=float(np.clip(r.home_rest-r.away_rest,-7,7)) if np.isfinite(r.home_rest-r.away_rest) else 0.
            x=np.r_[float(str(r.location).lower()!='neutral'),ho-ao,ad-hd,rest]
            actual=r.home_score-r.away_score
            if fit is not None:
                mu,sd,beta=fit; p=float(np.r_[1.,(x-mu)/sd]@beta)
                predictions.append(dict(id=r.game_id,season=int(season),week=int(week),prediction=p,actual=actual,market=r.spread_line,home_price=getattr(r,"home_spread_odds",np.nan),away_price=getattr(r,"away_spread_odds",np.nan)))
            if np.isfinite(actual): updates.append((r.game_id,x,actual))
        for gid,x,y in updates:
            train_x.append(x); train_y.append(y)
            if gid not in by_game: continue
            for r in by_game[gid].itertuples(index=False):
                values=np.array([getattr(r,k) for k in FEATURES],float); mask=np.isfinite(values); values=np.where(mask,values,0.)
                for key in [(r.posteam,'off'),(r.defteam,'def')]: sums[key]+=values; weights[key]+=mask
                league_sum+=values; league_w+=mask
    return pd.DataFrame(predictions)

if __name__=='__main__':
    p=argparse.ArgumentParser(); p.add_argument('--schedule',required=True); p.add_argument('--pbp',nargs='+',required=True); a=p.parse_args()
    s=pd.read_csv(a.schedule,low_memory=False)
    t=pd.concat([summarize(pd.read_parquet(path,columns=COLS)) for path in a.pbp],ignore_index=True)
    f=ats_probabilities(predict(s,t))
    report={name:metrics(f[(f.season>=lo)&(f.season<=hi)]) for name,lo,hi in [('development',2017,2019),('validation',2020,2022),('recent_reused',2023,2099)]}
    print(json.dumps({'status':'research_only','promotion_allowed':False,'efficiency_candidate':report},indent=2,allow_nan=False))
