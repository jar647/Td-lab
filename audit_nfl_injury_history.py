"""Read-only historical NFL injury replay. Archive proxy, not a production backtest.

Use only timestamped pregame OUT reports and earlier-week score residuals and
snap tables. Current archive cannot establish complete as-of reporting coverage.
Never use target-game snap counts to select or size a forecast.
"""
import json
from collections import defaultdict, Counter
from pathlib import Path
import math
import pandas as pd

ROOT = Path(__file__).resolve().parent
OUT = {'OUT','INACTIVE','IR','INJURED RESERVE','INJURED_RESERVE','SUSPENDED','PUP'}
OFF = {'RB','WR','TE','OL','OT','OG','C','T','G','FB'}
DEF = {'CB','DB','S','FS','SS','LB','ILB','OLB','DE','DT','DL','NT','EDGE'}
def side(pos):
    return 'offense' if pos in OFF else 'defense' if pos in DEF else None
def frame(x):
    return x if isinstance(x,pd.DataFrame) else pd.DataFrame(x.to_dicts())
def mean(xs):
    return sum(xs)/len(xs)
def variants(raw,n,snap_share):
    def shrink(k):
        return max(-6,min(6,raw*n/(n+k)))
    return {'none':0.,'current8':shrink(8),'shrink16':shrink(16),
            'shrink32':shrink(32),'shrink64':shrink(64),
            'snap_weighted32':shrink(32)*snap_share}
def evaluate(schedule, snaps, rosters, injuries, records):
    counters=Counter()
    games={}
    for g in schedule.itertuples():
        if str(g.game_type)!='REG':continue
        # nflverse gameday/gametime are Eastern time; skip ambiguous/missing.
        try:
            kickoff=pd.Timestamp(str(g.gameday)+' '+str(g.gametime)).tz_localize('America/New_York').tz_convert('UTC')
            if pd.isna(kickoff):raise ValueError()
        except Exception:
            counters['missing_kickoff']+=1;continue
        for t in (str(g.home_team),str(g.away_team)):
            key=(int(g.season),int(g.week),t)
            if key in games:raise ValueError('Duplicate team/week schedule')
            games[key]=(str(g.game_id),kickoff,str(g.home_team),str(g.away_team))
    rs={str(r['game_id']):r for r in records}
    if len(rs)!=len(records):raise ValueError('Duplicate score record')
    # Reject conflicting player IDs. Full-season roster is an identity join,
    # not a claim about when a player signed or was active.
    identity={}
    for (yr,t,p),rows in rosters.dropna(subset=['gsis_id','pfr_id','team']).groupby(['season','team','gsis_id']):
        ids=set(rows.pfr_id.astype(str))
        if len(ids)==1:identity[(int(yr),str(t),str(p))]=next(iter(ids))
    units={}
    for (yr,wk,t),rows in snaps.groupby(['season','week','team']):
        if rows.pfr_player_id.duplicated().any():continue
        for s in ('offense','defense'):
            vals=pd.to_numeric(rows[s+'_pct'],errors='coerce')
            if vals.isna().any() or not vals.between(0,1).all() or not 10.5<=vals.sum()<=11.5:continue
            units[(int(yr),int(wk),str(t),s)]=dict(zip(rows.pfr_player_id.astype(str),vals))
    # Use only archive rows last modified at least 24h before kickoff. This
    # sacrifices coverage to avoid timezone/date ambiguity. Do not assume that
    # a report absent from today's archive was absent at the forecast time.
    reports=defaultdict(list)
    for r in injuries.itertuples():
        key=(int(r.season),int(r.week),str(r.team))
        game=games.get(key)
        if game is None:continue
        stamp=pd.to_datetime(getattr(r,'date_modified',None),utc=True,errors='coerce')
        if pd.isna(stamp) or stamp>game[1]-pd.Timedelta(hours=24):
            counters['late_or_unknown_report_rows']+=1;continue
        if pd.isna(r.gsis_id):continue
        reports[key].append((stamp,str(r.gsis_id),str(r.position).upper(),str(r.report_status).upper()))
    observations=[]
    for (yr,wk,t),rows in sorted(reports.items()):
        gid,_,home,away=games[(yr,wk,t)]
        r=rs.get(gid)
        if r is None:continue
        if str(r['home'])!=home or str(r['away'])!=away:raise ValueError('Score identity mismatch')
        latest={}
        for stamp,p,pos,status in rows:
            if p not in latest or stamp>latest[p][0]:latest[p]=(stamp,pos,status)
            elif stamp==latest[p][0] and (pos,status)!=latest[p][1:]:latest[p]=(stamp,'UNKNOWN','CONFLICT')
        # Compare one unit with one reported non-QB absence. Joint absences
        # are deliberately excluded; no pretending to isolate one player.
        if any(status=='CONFLICT' or status in OUT and side(pos) is None for _,pos,status in latest.values()):
            counters['unresolved_or_other_out_team_games']+=1;continue
        for s in ('offense','defense'):
            out=[(p,pos) for p,(_,pos,status) in latest.items() if status in OUT and side(pos)==s]
            if len(out)!=1:
                if len(out)>1:counters['multi_out_units_excluded']+=1
                continue
            p,pos=out[0];pid=identity.get((yr,t,p))
            if not pid:
                counters['unresolved_identity']+=1;continue
            absent=[];present=[];shares=[]
            for season in (yr-1,yr):
                appeared=False
                for week in range(1,19):
                    if season==yr and week>=wk:break
                    snap=units.get((season,week,t,s))
                    if snap is None:continue
                    pct=snap.get(pid,0)
                    if pct>0:appeared=True
                    if not appeared:continue
                    h=games.get((season,week,t));old=rs.get(h[0]) if h else None
                    if not old:continue
                    affected=t if s=='offense' else h[3] if h[2]==t else h[2]
                    if str(old['home'])!=h[2] or str(old['away'])!=h[3]:raise ValueError('Training identity mismatch')
                    label='home' if affected==h[2] else 'away'
                    residual=float(old['actual_'+label])-float(old['candidate_'+label])
                    if not math.isfinite(residual):continue
                    if pct>0:present.append(residual);shares.append(float(pct))
                    else:absent.append(residual)
            n=min(len(absent),len(present))
            if n<3:
                counters['insufficient_history']+=1;continue
            affected=t if s=='offense' else away if home==t else home
            label='home' if affected==home else 'away'
            actual=float(r['actual_'+label])-float(r['candidate_'+label])
            raw=mean(absent)-mean(present);share=mean(shares)
            shifts=variants(raw,n,share)
            observations.append({'game_id':gid,'season':yr,'week':wk,'team':t,'player_id':p,'position':pos,'side':s,'affected':affected,'absent_games':len(absent),'present_games':len(present),'prior_snap_share':share,'raw_difference':raw,'actual_residual':actual,'shifts':shifts})
    # Require only one eligible unit in a physical game to avoid pretending
    # individual score-error improvements are independent or additive.
    per_game=Counter(o['game_id'] for o in observations)
    isolated=[o for o in observations if per_game[o['game_id']]==1]
    def stats(rows):
        return {'games':len(rows),'mae':{k:mean([abs(o['actual_residual']-o['shifts'][k]) for o in rows]) for k in variants(0,3,1)} if rows else {}}
    return {'status':'ARCHIVE_PROXY_RESEARCH_ONLY','coverage':dict(counters),
            'eligible_units':len(observations),'isolated_games':len(isolated),
            'all':stats(isolated),'by_season':{str(y):stats([o for o in isolated if o['season']==y]) for y in sorted(set(o['season'] for o in isolated))},
            'by_position':{p:stats([o for o in isolated if o['position']==p]) for p in sorted(set(o['position'] for o in isolated))},
            'observations':isolated,'limits':['Archive rows are not complete historical as-of snapshots. 24h cutoff is conservative. Other injuries and replacements remain confounders.','Only prior-week QB-proxy residuals and complete snap tables after first appearance are used. Not identical to live model residuals.','Snap weighting is a research alternative, not a fitted causal player value. No promotion or production writes.']}
def main():
    import nflreadpy
    records=json.loads((ROOT/'data/nfl_score_model_audit.json').read_text())['records']
    years=sorted(set(int(r['season']) for r in records))
    schedule=frame(nflreadpy.load_schedules())
    loaded={k:[] for k in ('injuries','rosters','snaps')}
    errors=[]
    for year in range(min(years)-1,max(years)+1):
        for name,loader in [('injuries',nflreadpy.load_injuries),('rosters',nflreadpy.load_rosters),('snaps',nflreadpy.load_snap_counts)]:
            try:
                f=frame(loader([year]))
                if 'season' not in f:f['season']=year
                if not f.empty:loaded[name].append(f)
                else:errors.append({'season':year,'source':name,'error':'empty'})
            except Exception as exc:errors.append({'season':year,'source':name,'error':str(exc)})
    if not all(loaded.values()):
        print(json.dumps({'status':'BLOCKED_MISSING_SOURCE','source_errors':errors},indent=2));return
    result=evaluate(schedule,pd.concat(loaded['snaps'],ignore_index=True),pd.concat(loaded['rosters'],ignore_index=True),pd.concat(loaded['injuries'],ignore_index=True),records)
    result['source_errors']=errors
    print(json.dumps(result,indent=2,allow_nan=False))
if __name__=='__main__':main()
