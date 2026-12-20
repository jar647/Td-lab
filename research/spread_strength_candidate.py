"""Research-only spread strength candidates; no production promotion or betting decisions.

NFL schedules are public nflverse records. Past-market ratings may ingest only
completed earlier weeks. Current quotes and realized target QBs are never features.
NBA inputs are archived completed team box scores. No target box score is used.
"""
from collections import defaultdict
import argparse
import json
import numpy as np
import pandas as pd


def nfl_forecasts(schedule, market_weight=.5, team_k=.11, qb_k=.06):
    s = schedule.copy().sort_values(['season', 'week', 'game_id'])
    if s.game_id.duplicated().any():
        raise ValueError('duplicate game IDs')
    s = s[s.game_type == 'REG']
    team, qb, latest = defaultdict(float), defaultdict(float), {}
    venue, prev = 1.5, None
    predictions = []
    for (year, week), games in s.groupby(['season', 'week']):
        if year != prev:
            if prev is not None:
                for t in team: team[t] *= .65
                for q in qb: qb[q] *= .85
            prev = year
        updates = []
        for r in games.itertuples(index=False):
            h, a = r.home_team, r.away_team
            neutral = str(r.location).lower() == 'neutral'
            v = 0 if neutral else venue
            projection = team[h] - team[a] + v + qb[latest.get(h)] - qb[latest.get(a)]
            actual = r.home_score - r.away_score
            market = r.spread_line
            predictions.append(dict(id=r.game_id, season=int(year), week=int(week),
                                    prediction=projection, actual=actual, market=market,
                                    home_price=getattr(r,"home_spread_odds",np.nan),
                                    away_price=getattr(r,"away_spread_odds",np.nan)))
            if not np.isfinite(actual):
                continue
            hq = r.home_qb_id if pd.notna(r.home_qb_id) else None
            aq = r.away_qb_id if pd.notna(r.away_qb_id) else None
            fit = team[h] - team[a] + v + qb[hq] - qb[aq]
            label = (1-market_weight)*actual + market_weight*market if np.isfinite(market) else actual
            updates.append((h, a, hq, aq, float(np.clip(label-fit, -28, 28)), neutral))
        # All games in a week are forecast before any results from that week enter ratings.
        for h, a, hq, aq, error, neutral in updates:
            team[h] += team_k*error; team[a] -= team_k*error
            if hq: qb[hq] += qb_k*error; latest[h] = hq
            if aq: qb[aq] -= qb_k*error; latest[a] = aq
            if not neutral: venue = float(np.clip(venue + .005*error, 0, 4))
    return pd.DataFrame(predictions)


def nba_forecasts(games, days=35, penalty=8, efficiency=False):
    s = pd.DataFrame(games).copy()
    if s.id.duplicated().any(): raise ValueError('duplicate game IDs')
    s['date'] = pd.to_datetime(s.date, utc=True)
    s = s.sort_values('date')
    predictions = []
    for g in s.itertuples(index=False):
        # Conservative one-day gap: target-day finals and late-night incomplete games excluded.
        cutoff = g.date - pd.Timedelta(days=1)
        past = s[(s.date < cutoff) & (s.date >= cutoff-pd.Timedelta(days=days))]
        past = past[past.homePoints.notna() & past.awayPoints.notna()]
        teams = sorted(set(past.home)|set(past.away)); n = len(teams)
        if len(past)<40 or g.home not in teams or g.away not in teams: continue
        ix = {t:i for i,t in enumerate(teams)}
        d = 2+2*n if efficiency else 1+n
        A = np.eye(d)*penalty; b = np.zeros(d)
        if efficiency:
            A[0,0]=1e-6; A[1,1]=12; b[1]=24
        else: A[0,0]=12; b[0]=24
        for r in past.itertuples(index=False):
            v = 0 if r.neutral else 1
            h,a = r.homePoints,r.awayPoints
            hi,ai=ix[r.home],ix[r.away]
            if efficiency:
                denom=r.poss*r.duration/48
                if not np.isfinite(denom) or denom<=0: continue
                for pts,t,o,u in [(h,hi,ai,.5*v),(a,ai,hi,-.5*v)]:
                    ids=[0,1,2+t,2+n+o]; x=np.array([1,u,1,1]); y=pts*100/denom
                    A[np.ix_(ids,ids)]+=np.outer(x,x); b[ids]+=x*y
            else:
                ids=[0,1+hi,1+ai]; x=np.array([v,1,-1]); A[np.ix_(ids,ids)]+=np.outer(x,x); b[ids]+=x*(h-a)
        beta=np.linalg.solve(A,b); hi,ai=ix[g.home],ix[g.away]; v=0 if g.neutral else 1
        if efficiency:
            h=beta[0]+.5*v*beta[1]+beta[2+hi]+beta[2+n+ai]
            a=beta[0]-.5*v*beta[1]+beta[2+ai]+beta[2+n+hi]
            hp=past[(past.home==g.home)|(past.away==g.home)].poss.mean()
            ap=past[(past.home==g.away)|(past.away==g.away)].poss.mean()
            m=(h-a)*(hp+ap)/200
        else: m=v*beta[0]+beta[1+hi]-beta[1+ai]
        predictions.append(dict(id=g.id,date=g.date,prediction=m,actual=g.homePoints-g.awayPoints))
    return pd.DataFrame(predictions)


def ats_probabilities(rows, min_history=200):
    """Apply prior-week residual distribution, not price direction, to each target line.
    Conditional cover probability excludes pushes, aligned with no-vig market fair.
    No current outcomes or prices enter the model probability. No promotion implied.
    """
    out=rows.copy(); out['home_cover']=np.nan; out['market_fair']=np.nan
    residuals=[]
    for _,week in out.groupby(['season','week'],sort=True):
        past=np.asarray(residuals[-1000:],float)
        for i,r in week.iterrows():
            if not np.isfinite(r.market): continue
            if len(past)>=min_history:
                margins=np.rint(float(r.prediction)+past)
                wins=int((margins>r.market).sum()); losses=int((margins<r.market).sum())
                if wins+losses: out.loc[i,'home_cover']=(wins+.5)/(wins+losses+1.)
            h,a=r.get('home_price',np.nan),r.get('away_price',np.nan)
            if all(np.isfinite(x) and abs(x)>=100 for x in [h,a]):
                implied=lambda x: -x/(-x+100.) if x<0 else 100./(x+100.)
                out.loc[i,'market_fair']=implied(h)/(implied(h)+implied(a))
        residuals.extend((week.actual-week.prediction).dropna().tolist())
    return out


def metrics(rows):
    rows=rows.dropna(subset=['actual','prediction']); y=rows.actual; p=rows.prediction
    if not len(rows): return dict(n=0)
    m=dict(n=len(rows),mae=float(abs(p-y).mean()),rmse=float(np.sqrt(((p-y)**2).mean())))
    if 'market' in rows:
        q=rows.dropna(subset=['market']); p=q.prediction; y=q.actual; line=q.market
        sides=(line!=0)&(abs(p-line)>.01)
        settled=sides&(line!=y)
        if sides.any(): m['underdog_direction_rate']=float(((p-line)*line<0)[sides].mean())
        if settled.any(): m['spread_direction_accuracy']=float(((p-line)*(y-line)>0)[settled].mean())
        if len(q): m['market_margin_mae']=float(abs(line-y).mean())
        if 'home_cover' in q and 'market_fair' in q:
            paired=q[(q.actual!=q.market)].dropna(subset=['home_cover','market_fair'])
            if len(paired):
                outcome=(paired.actual>paired.market).astype(float)
                m['probability_n']=len(paired)
                m['cover_brier']=float(((paired.home_cover-outcome)**2).mean())
                m['market_fair_brier']=float(((paired.market_fair-outcome)**2).mean())
    return m


def report(nfl_path,nba_path):
    result={'status':'research_only','promotion_allowed':False,'nfl':{},'nba':{}}
    nfl=pd.read_csv(nfl_path,low_memory=False)
    for name,weight,tk,qk in [('independent_slow',0,.07,.04),('historical_market_qb',.5,.11,.06)]:
        frames=ats_probabilities(nfl_forecasts(nfl,weight,tk,qk))
        result['nfl'][name]={label:metrics(frames[(frames.season>=lo)&(frames.season<=hi)]) for label,lo,hi in [('development',2017,2019),('validation',2020,2022),('recent_reused',2023,2099)]}
    if nba_path:
        games=json.load(open(nba_path))
        for name,days,eff in [('margin35',35,False),('efficiency35',35,True),('efficiency90',90,True)]:
            f=nba_forecasts(games,days,efficiency=eff)
            dates=f.date
            result['nba'][name]={label:metrics(f[(dates>=pd.Timestamp(lo,tz='UTC'))&(dates<pd.Timestamp(hi,tz='UTC'))]) for label,lo,hi in [('development','2026-10-01','2026-12-01'),('validation','2026-12-01','2026-12-11'),('recent_reused','2026-12-11','2099-01-01')]}
    return result


if __name__=='__main__':
    parser=argparse.ArgumentParser(); parser.add_argument('--nfl',required=True); parser.add_argument('--nba'); args=parser.parse_args()
    print(json.dumps(report(args.nfl,args.nba),indent=2,allow_nan=False))
