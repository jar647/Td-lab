#!/usr/bin/env python3
"""THE PROP VAULT: nflverse PBP -> audited matchup feed.
No invented values: omit incomplete records; no bookmaker odds or TD probabilities.
"""
import json, os, sys
from datetime import datetime, timezone
from pathlib import Path
import pandas as pd
from injury_readiness import diagnose_injury_feed, trusted_injury_rows
from nfl_starters import apply_starter_context
from nfl_depth_charts import apply_depth_chart_context, fetch_depth_charts
from nfl_live_injuries import fetch_live_injuries
from nfl_weather import kickoff_utc

from nfl_season import resolve_nfl_season

SEASON = resolve_nfl_season(datetime.now(timezone.utc), os.getenv('TDLAB_SEASON'))
# Recent-form window for game charts and usage trends. Season averages,
# including every defensive allowance and league rank, use all completed games.
WINDOW = int(os.getenv('TDLAB_WINDOW', '5'))
OUT = Path(__file__).resolve().parent / 'data'
OUT.mkdir(exist_ok=True)

def frame(x):
    return x.to_pandas() if hasattr(x, 'to_pandas') else pd.DataFrame(x)

def required(df, columns, label):
    missing = set(columns) - set(df.columns)
    if missing: raise RuntimeError(f'{label}: missing required columns {sorted(missing)}; no feed published')

def upcoming_regular_games(schedules, now):
    games = schedules[(pd.to_numeric(schedules.season, errors='coerce') == SEASON) &
                      schedules.game_type.astype(str).str.upper().eq('REG')].copy()
    game_dates = pd.to_datetime(games.gameday, errors='coerce', utc=True)
    kickoffs = pd.to_datetime([kickoff_utc(row, row.home_team) for _, row in games.iterrows()], utc=True)
    games['scheduled_at'] = pd.Series(kickoffs, index=games.index)
    has_kickoff = games.scheduled_at.notna()
    upcoming = ((has_kickoff & games.scheduled_at.gt(pd.Timestamp(now))) |
                (~has_kickoff & game_dates.ge(pd.Timestamp(now).normalize())))
    games['scheduled_at'] = games.scheduled_at.fillna(game_dates)
    return games.loc[upcoming].sort_values(['scheduled_at', 'week'])


def official_stat_plays(plays):
    """Keep stat-bearing spikes/kneels even when the general play flag is zero."""
    required(plays, ['qb_spike', 'qb_kneel', 'two_point_attempt'], 'official stat plays')
    mask = pd.to_numeric(plays.two_point_attempt, errors='coerce').eq(0)
    if 'play' in plays:
        mask &= (pd.to_numeric(plays.play, errors='coerce').fillna(1).eq(1) |
                 pd.to_numeric(plays.qb_spike, errors='coerce').eq(1) |
                 pd.to_numeric(plays.qb_kneel, errors='coerce').eq(1))
    if 'no_play' in plays:
        mask &= pd.to_numeric(plays.no_play, errors='coerce').fillna(0).eq(0)
    return plays[mask].copy()

def official_pass_attempts(plays):
    """NFL pass attempts exclude sacks and two-point tries; spikes still count."""
    required(plays, ['pass_attempt', 'qb_spike', 'sack', 'two_point_attempt'], 'official pass attempts')
    return plays[(pd.to_numeric(plays.pass_attempt, errors='coerce').eq(1) | pd.to_numeric(plays.qb_spike, errors='coerce').eq(1)) &
                 pd.to_numeric(plays.sack, errors='coerce').eq(0) &
                 pd.to_numeric(plays.two_point_attempt, errors='coerce').eq(0)].copy()

def official_rush_attempts(plays):
    """Official rushing totals include QB kneeldowns, excluding two-point tries."""
    required(plays, ['rush_attempt', 'qb_kneel', 'two_point_attempt'], 'official rush attempts')
    return plays[(pd.to_numeric(plays.rush_attempt, errors='coerce').eq(1) |
                  pd.to_numeric(plays.qb_kneel, errors='coerce').eq(1)) &
                 pd.to_numeric(plays.two_point_attempt, errors='coerce').eq(0)].copy()

def mean(x): return round(float(x), 3)

def add_anytime_touchdowns(player_stats, plays):
    """Credit rushing/receiving touchdowns to the scorer, never the passer.

    The caller supplies completed, pregame-only season plays. Reapply official
    stat filtering so conversions and nullified plays cannot become TD history.
    """
    source=official_stat_plays(plays)
    required(source,['touchdown','td_team','posteam','week','receiver_player_id',
                     'rusher_player_id','pass_touchdown','rush_touchdown'],'anytime touchdown statistics')
    scores=source[pd.to_numeric(source.touchdown,errors='coerce').eq(1) &
                  source.td_team.astype(str).eq(source.posteam.astype(str))]
    rush=official_rush_attempts(scores[pd.to_numeric(scores.rush_touchdown,errors='coerce').eq(1)])
    received=scores[pd.to_numeric(scores.pass_touchdown,errors='coerce').eq(1)]
    for data,identity,field in ((rush,'rusher_player_id','rushTDs'),
                                (received,'receiver_player_id','recTDs')):
        data=data[data[identity].notna()].copy()
        data['scorer_id']=data[identity].astype(str)
        for (team,pid,week),group in data.groupby(['posteam','scorer_id','week']):
            player_stats.setdefault((str(team),str(pid),int(week)),{})[field]=int(len(group))
    return player_stats

def display_roster_players(rosters, weekly_rosters, slate, season, week, now,
                          existing_records=(), injury_status=None, practice_status=None):
    """Display-only roster identities omitted from the verified model feed.

    Roster membership is not game-day clearance or a confirmed starting role.
    No appearance, zero stat, projection or score is fabricated for these rows.
    """
    injury_status=injury_status or {};practice_status=practice_status or {}
    existing={str(p['player_id']) for p in existing_records}
    roster=rosters.copy()
    if 'season' in roster:roster=roster[pd.to_numeric(roster.season,errors='coerce').eq(season)]
    if 'week' in roster:
        roster=roster[pd.to_numeric(roster.week,errors='coerce').le(week)].sort_values('week')
    roster=roster.dropna(subset=['gsis_id','team','position']).drop_duplicates('gsis_id',keep='last')
    current={str(row.gsis_id):row.to_dict() for _,row in roster.iterrows()}
    weekly={}
    if weekly_rosters is not None and not weekly_rosters.empty and {'gsis_id','week'}.issubset(weekly_rosters.columns):
        rows=weekly_rosters.copy()
        if 'season' in rows:rows=rows[pd.to_numeric(rows.season,errors='coerce').eq(season)]
        rows=rows[pd.to_numeric(rows.week,errors='coerce').le(week)].sort_values('week')
        for _,row in rows.dropna(subset=['gsis_id']).drop_duplicates('gsis_id',keep='last').iterrows():
            pid=str(row.gsis_id);weekly[pid]=row.to_dict()
            # Old weekly team/status records cannot overwrite current annual
            # transfers or releases; the current-week snapshot can.
            base=current.get(pid,{})
            clean={k:v for k,v in row.items() if pd.notna(v)}
            current[pid]={**base,**clean} if int(row.week)==week or not base else {**clean,**base}
    opponents={str(team):str(opp) for _,game in slate.iterrows()
               for team,opp in ((game.home_team,game.away_team),(game.away_team,game.home_team))}
    records=[]
    removed={'CUT','RET','RETIRED','EXE','TRD','TRT','TRADED','RELEASED'}
    reserved={'IR','RES','RESERVE/INJURED','INJURED RESERVE','INJURED_RESERVE','RESERVE-INJURED',
              'PUP','RESERVE/PUP','NFI','RESERVE/NFI','SUSPENDED','RESERVE/SUSPENDED','DEV'}
    null_fields=('tdallowed','rzallowed','rzshare','playerRz','goalLine5','recentRz2',
        'playerPassTDs','recent3PassTDs','playerPassYards','playerPassAttempts',
        'playerRushYards','playerCarries','playerRecYards','playerReceptions',
        'playerTargets','playerTargetShare','playerRzTargets','snapShare','airYardsPerGame',
        'playerAnytimeTDs','recent3AnytimeTDs','playerRushTDs','playerRecTDs',
        'defPassTDsAllowed','defPassYardsAllowed','defPassAttemptsAllowed',
        'defRushYardsAllowed','defRushAttemptsAllowed','defRecYardsAllowed',
        'defReceptionsAllowed','defTargetsAllowed','defRzTargetsAllowed',
        'recent3PassAttempts','recent3PassYards','recent3Carries','recent3RushYards',
        'recent3Targets','recent3RecYards','recent3Receptions')
    for pid,row in current.items():
        team=str(row.get('team',''));pos=str(row.get('position','')).upper()
        if pid in existing or team not in opponents or pos not in {'QB','RB','WR','TE'}:continue
        status=str(row.get('status','')).strip().upper()
        if status in removed:continue
        name=next((str(row[k]).strip() for k in ('player_name','full_name','display_name')
                   if k in row and pd.notna(row[k]) and str(row[k]).strip()),None)
        if not name:continue
        reserve_status='DEV' if status=='DEV' else 'PUP' if 'PUP' in status else 'NFI' if 'NFI' in status else 'SUSPENDED' if 'SUSPEND' in status else 'RES' if status=='RES' else 'IR'
        # An injury report cannot promote a reserve or practice-squad player
        # back onto the active roster merely by labeling them questionable.
        health=reserve_status if status in reserved else injury_status.get(pid,
            'ROSTER_ACTIVE' if status in {'ACT','ACTIVE','ROSTER_ACTIVE'} else 'UNVERIFIED')
        source_week=int(weekly[pid]['week']) if pid in weekly else None
        if source_week is not None and source_week<week and health=='ROSTER_ACTIVE':health='UNVERIFIED'
        number=row.get('jersey_number');number=int(number) if pd.notna(number) and str(number).replace('.','',1).isdigit() and float(number).is_integer() and 0<=float(number)<=99 else None
        records.append({**dict.fromkeys(null_fields),
            'player_id':pid,'player':name,'team':team,'opp':opponents[team],'pos':pos,
            'jersey_number':number,'market':'ATD','availability':health,
            'games':0,'seasonGamesPlayed':0,'last5GamesPlayed':0,
            'playerAppearancesVerified':False,'displayOnly':True,
            'seasonGameStats':[],'last5GameStats':[],'seasonAverages':{},'last5Averages':{},
            'injuryReportStatus':injury_status.get(pid,'NOT_REPORTED'),
            'injuryPracticeStatus':practice_status.get(pid,'NOT_REPORTED'),
            'gameDayAvailability':'UNVERIFIED','odds':'','prob':'',
            'coverageReason':'Roster-listed player is not covered by the verified matchup sample. No score or simulation is inferred.',
            'rosterSource':{'provider':'nflverse','dataset':'rosters_weekly' if pid in weekly else 'rosters',
                            'season':season,'week':source_week,'generated_at':now.isoformat()},
            'notes':'Display-only roster entry. Starting role, verified appearance history and model inputs are unavailable.'})
    return sorted(records,key=lambda p:(p['team'],p['pos'],p['player']))

def add_pbp_verified_skill_appearances(appearance_games, player_stats, position_by_id):
    """Count skill-player appearances proven by an actual rush or target.

    PFR snap-count IDs can fail to join even when nflverse play-by-play records
    a player's real offensive touches. Actual carries/targets are sufficient
    proof of participation; zero-stat team games still require snap evidence.
    """
    for (team, player_id, week), stats in player_stats.items():
        if position_by_id.get(str(player_id)) not in ('RB', 'WR', 'TE'):
            continue
        touches = int(stats.get('rushAttempts', 0) or 0) + int(stats.get('targets', 0) or 0)
        if touches > 0:
            appearance_games.setdefault((str(team), str(player_id)), set()).add(int(week))
    return appearance_games



def verified_player_season(player_id, appearance_games, player_stats, game_lookup):
    """All verified appearances by stable player ID, regardless of current team.

    Do not count team games, unverified zeroes, duplicate fixtures or
    ambiguous records. Team identity is retained for role-specific metrics.
    """
    appearances={(tm,w) for (tm,pid),weeks in appearance_games.items()
                 if pid==player_id for w in weeks if (tm,w) in game_lookup}
    if not appearances or len(appearances)>17:
        return None
    if any((tm,w) not in appearances for tm,pid,w in player_stats if pid==player_id):
        return None
    records=[]
    seen=set()
    for tm,w in sorted(appearances,key=lambda pair:(pair[1],pair[0])):
        game_id=game_lookup[(tm,w)]
        if not game_id or game_id in seen:
            return None
        seen.add(game_id)
        metrics=player_stats.get((tm,player_id,w),{})
        records.append({'week':w,'gameId':game_id,'team':tm,
                        **{k:metrics.get(k,0) for k in
                           ('passYards','passAttempts','rushYards','rushAttempts',
                            'recYards','receptions','targets','passTDs','rushTDs','recTDs')}})
    return records


def availability(injuries, week):
    """Use current-week official game reports only; absence of a report is unknown."""
    if injuries is None or injuries.empty:
        return {}
    needed={'gsis_id','week','report_status'}
    if not needed.issubset(injuries.columns):
        return {}
    rows=injuries.copy()
    if 'season' in rows:
        rows=rows[pd.to_numeric(rows.season,errors='coerce')==SEASON]
    rows=rows[pd.to_numeric(rows.week,errors='coerce')==week]
    if 'date_modified' in rows:
        rows=rows.sort_values('date_modified',na_position='first')
    result={}
    for _,r in rows.iterrows():
        pid=str(r.gsis_id)
        status=str(r.report_status).strip().upper()
        if status in ('OUT','DOUBTFUL','QUESTIONABLE'):
            result[pid]=status
    return result

def practice_flags(injuries, week):
    """Surface limited/DNP practice risk; never confuse practice DNP with game OUT."""
    if injuries is None or injuries.empty:
        return {}
    if not {'gsis_id','week','practice_status'}.issubset(injuries.columns):
        return {}
    rows=injuries.copy()
    if 'season' in rows:
        rows=rows[pd.to_numeric(rows.season,errors='coerce')==SEASON]
    rows=rows[pd.to_numeric(rows.week,errors='coerce')==week]
    if 'date_modified' in rows:
        rows=rows.sort_values('date_modified',na_position='first')
    result={}
    for _,r in rows.iterrows():
        if pd.isna(r.gsis_id): continue
        pid=str(r.gsis_id)
        raw=str(r.practice_status).strip().upper()
        if raw in ('DNP','DID NOT PARTICIPATE','DID_NOT_PARTICIPATE') or 'DID NOT PARTICIPATE' in raw:
            result[pid]='DNP_PRACTICE'
        elif 'LIMITED' in raw or raw=='LP':
            result[pid]='LIMITED_PRACTICE'
        elif raw in ('FULL','FULL PARTICIPATION','FP'):
            result.pop(pid,None)
    return result

def live_injury_reports(payload, roster_team, slate, season, week):
    """Accept collector reports only for the same GSIS identity and fixture.

    The collector verifies source timestamps and ESPN-to-GSIS joins. Recheck
    the downstream publication scope here so an injected or cached payload
    cannot apply a designation to a transferred player or another game.
    """
    if not isinstance(payload, dict) or not isinstance(payload.get('reports'), dict):
        return {}
    if not {'game_id', 'home_team', 'away_team'}.issubset(slate.columns):
        return {}
    fixtures=[]
    for _, game in slate.iterrows():
        for team, opponent in ((game.home_team, game.away_team), (game.away_team, game.home_team)):
            fixtures.append((str(game.game_id), str(team), str(opponent)))
    reports={}
    for pid, report in payload['reports'].items():
        if not isinstance(pid, str) or not isinstance(report, dict):
            continue
        if not isinstance(report.get('status'), str) or report['status'] not in {'OUT', 'DOUBTFUL', 'QUESTIONABLE'}:
            continue
        if report.get('season') != season or report.get('week') != week:
            continue
        if not isinstance(report.get('team'), str) or roster_team.get(pid) != report['team']:
            continue
        fixture=(report.get('gameId'), report['team'], report.get('opponent'))
        if fixtures.count(fixture) != 1:
            continue
        reports[pid]=dict(report)
    return reports


def completed_season_matchup_plays(pbp,schedules,week,now):
    # All completed regular-season games before the upcoming week are the
    # matchup baseline. Include same-week games only when the schedule has
    # both final scores and two-sided recorded PBP; never include live games.
    eligible = pbp[(pd.to_numeric(pbp.season,errors='coerce') == SEASON) &
                   (pd.to_numeric(pbp.week,errors='coerce') < week)].copy()
    if 'season_type' in eligible:eligible=eligible[eligible.season_type.astype(str).str.upper().eq('REG')]
    eligible = official_stat_plays(eligible[eligible.posteam.notna() & eligible.defteam.notna()])
    completed = eligible[['defteam','game_id','week']].drop_duplicates()
    completed['week'] = pd.to_numeric(completed.week,errors='coerce')
    completed = completed.dropna(subset=['week']).sort_values(['week','game_id'])
    selected_pairs = set(zip(completed.defteam.astype(str),completed.game_id.astype(str)))
    matchup_teams = eligible[['game_id','posteam','defteam']].drop_duplicates()
    complete_games = set(matchup_teams.loc[
        matchup_teams.apply(lambda row:
            (str(row.defteam),str(row.game_id)) in selected_pairs and
            (str(row.posteam),str(row.game_id)) in selected_pairs,axis=1),
        'game_id'].astype(str))
    plays = eligible[eligible.game_id.astype(str).isin(complete_games)].copy()
    if {'game_id','home_score','away_score'}.issubset(schedules.columns):
        final = schedules[(pd.to_numeric(schedules.season,errors='coerce')==SEASON) &
                          schedules.game_type.astype(str).str.upper().eq('REG') &
                          (pd.to_numeric(schedules.week,errors='coerce')==week) &
                          pd.to_numeric(schedules.home_score,errors='coerce').notna() &
                          pd.to_numeric(schedules.away_score,errors='coerce').notna()]
        same_week = pbp[(pd.to_numeric(pbp.season,errors='coerce')==SEASON) &
                        pbp.game_id.astype(str).isin(final.game_id.astype(str))].copy()
        same_week = official_stat_plays(same_week[same_week.posteam.notna() & same_week.defteam.notna()])
        for game_id, rows in same_week.groupby('game_id'):
            fixture=final[final.game_id.astype(str)==str(game_id)]
            if len(fixture)!=1:continue
            f=fixture.iloc[0]
            kickoff=kickoff_utc(f,f.home_team)
            if kickoff is None or pd.isna(kickoff) or pd.Timestamp(kickoff)+pd.Timedelta(hours=4)>pd.Timestamp(now):continue
            expected={str(f.home_team),str(f.away_team)}
            if set(rows.posteam.astype(str))==expected and set(rows.defteam.astype(str))==expected:
                plays=pd.concat([plays,rows],ignore_index=True)
    if plays.empty: raise RuntimeError('No jointly complete games in season-to-date window')
    return eligible,plays


def build(pbp, schedules, rosters, now=None, injuries=None, weekly_rosters=None, snap_counts=None, depth_charts=None, live_injuries=None):
    now = now or datetime.now(timezone.utc)
    required(pbp, ['season','week','game_id','posteam','defteam','yardline_100','play_type',
                   'rush_attempt','pass_attempt','rusher_player_id','receiver_player_id',
                   'rusher_player_name','receiver_player_name','touchdown','td_team','sack','qb_kneel','qb_spike','two_point_attempt'], 'play-by-play')
    required(schedules,['season','week','game_type','home_team','away_team','gameday'], 'schedules')
    required(rosters,['gsis_id','position','team'], 'rosters')
    upcoming = upcoming_regular_games(schedules, now)
    if upcoming.empty: raise RuntimeError('No upcoming regular-season games in schedule; refusing to publish stale matchups')
    week = int(upcoming.iloc[0].week)
    slate = upcoming[upcoming.week == week]
    if slate.empty: raise RuntimeError('No games in upcoming week')
    eligible,plays=completed_season_matchup_plays(pbp,schedules,week,now)
    roster = rosters.copy()
    if 'season' in roster: roster=roster[pd.to_numeric(roster.season,errors='coerce')==SEASON]
    if 'week' in roster: roster=roster.sort_values('week')
    roster=roster.dropna(subset=['gsis_id','position']).drop_duplicates('gsis_id',keep='last')
    # Resolve GSIS IDs to actual roster names; PBP may contain IDs or abbreviated labels.
    roster_name_column=next((col for col in ('player_name','full_name','display_name') if col in roster.columns),None)
    roster_names={}
    if roster_name_column:
        for _,person in roster.iterrows():
            name=person.get(roster_name_column)
            if pd.notna(name) and str(name).strip() and str(name).strip()!=str(person.gsis_id):
                roster_names[str(person.gsis_id)]=str(name).strip()
    pos_by_id=dict(zip(roster.gsis_id.astype(str),roster.position.astype(str)))
    # Use each player's nflverse weekly roster position for the actual play week.
    weekly_positions={}
    if weekly_rosters is not None and not weekly_rosters.empty:
        required(weekly_rosters,['gsis_id','week','position'],'weekly rosters')
        wr=weekly_rosters.copy()
        if 'season' in wr:
            wr=wr[pd.to_numeric(wr.season,errors='coerce')==SEASON]
        wr=wr.dropna(subset=['gsis_id','week','position'])
        wr['week']=pd.to_numeric(wr.week,errors='coerce')
        wr=wr.dropna(subset=['week'])
        wr['position']=wr.position.astype(str).str.upper().str.strip()
        wr=wr[wr.position.isin(('QB','RB','WR','TE'))]
        weekly_positions={(str(r.gsis_id),int(r.week)):str(r.position)
                          for r in wr.drop_duplicates(['gsis_id','week'],keep='last').itertuples()}
    def play_position(pid, play_week):
        if pd.isna(pid): return None
        return weekly_positions.get((str(pid),int(play_week))) or pos_by_id.get(str(pid))

    # Explicit inactive roster designations are stronger than missing injury reports.
    # Unknown or undocumented roster statuses are not assumed active.
    roster_status={}
    if 'status' in roster.columns:
        roster_status=dict(zip(roster.gsis_id.astype(str),roster.status.fillna('').astype(str).str.upper().str.strip()))
    unavailable_roster={'INJURED RESERVE','INJURED_RESERVE','RESERVE/INJURED','RESERVE-INJURED','IR','RESERVE/PUP','RESERVE/NFI','PUP','NFI','SUSPENDED','RESERVE/SUSPENDED'}
    # An opportunity is a documented red-zone rush or an intended target inside the 20.
    # Exclude penalties/no-plays and pass plays without a recorded intended receiver.
    rz = plays[pd.to_numeric(plays.yardline_100,errors='coerce').between(1,20)].copy()
    if rz.empty: raise RuntimeError('No valid red-zone plays in the completed season')
    rows=[]
    for _,p in rz.iterrows():
        rush = pd.to_numeric(p.rush_attempt,errors='coerce')==1
        pas = pd.to_numeric(p.pass_attempt,errors='coerce')==1
        if rush:
            pid=p.rusher_player_id; name=p.rusher_player_name; kind='RUSH'
        elif pas and pd.notna(p.receiver_player_id):
            pid=p.receiver_player_id; name=p.receiver_player_name; kind='REC'
        else: continue
        if pd.isna(pid) or pd.isna(name): continue
        position=play_position(pid,p.week) or ''
        if position not in ('QB','RB','WR','TE'): continue
        td = (pd.to_numeric(p.touchdown,errors='coerce')==1 and str(p.td_team)==str(p.posteam))
        rows.append({'week':int(p.week),'game_id':str(p.game_id),'team':str(p.posteam),'defense':str(p.defteam),
                     'player_id':str(pid),'player':str(name),'pos':position,'kind':kind,'td':int(td),'inside5':int(float(p.yardline_100)<=5)})
    events=pd.DataFrame(rows)
    if events.empty: raise RuntimeError('No position-verified red-zone opportunities')
    # Each team's sample denominator counts actual played games, not weeks on the calendar.
    played=plays[['game_id','posteam','defteam']].drop_duplicates()
    offense_games=played.groupby('posteam').game_id.nunique().to_dict()
    # Team-level REAL passing attempts, averaged over all completed offensive
    # games this season. Used only when an individual QB has insufficient
    # verified history. This never supplies an invented quarterback identity.
    prior_passes=official_pass_attempts(plays)
    team_pass_attempts=prior_passes.groupby('posteam').size().to_dict()
    defense_games=played.groupby('defteam').game_id.nunique().to_dict()
    team_events=events.groupby('team').size().to_dict()
    player_events=events.groupby(['team','player_id']).size().to_dict()
    player_inside5=events.groupby(['team','player_id']).inside5.sum().to_dict()
    # Short-window usage trend: observed opportunities in the latest two completed weeks.
    recent_start=max(1,week-2)
    recent_events=events[events.week>=recent_start]
    recent_games=played[played.game_id.isin(plays.loc[pd.to_numeric(plays.week,errors='coerce')>=recent_start,'game_id'].astype(str))]
    recent_offense_games=recent_games.groupby('posteam').game_id.nunique().to_dict()
    recent_player_events=recent_events.groupby(['team','player_id']).size().to_dict()
    player_td=events.groupby(['defense','pos']).td.sum().to_dict()
    def_opp=events.groupby(['defense','pos']).size().to_dict()
    # Position-specific receiving production and target volume from valid pass attempts.
    # PBP does not measure snap participation; do not invent snap share.
    # Fail closed if a required defensive-stat source field disappears.
    # Otherwise missing columns can silently turn real allowances into zero.
    required(plays,['receiving_yards','rushing_yards','passing_yards','complete_pass'],
             'defensive-stat play-by-play')
    receiving_available=True
    targets=plays[(pd.to_numeric(plays.pass_attempt,errors='coerce')==1)&plays.receiver_player_id.notna()].copy()
    targets['pid']=targets.receiver_player_id.astype(str)
    targets['pos']=[play_position(pid,w) for pid,w in zip(targets.pid,targets.week)]
    unknown_targets=targets[~targets.pos.isin(['RB','WR','TE'])]
    if not unknown_targets.empty:
        examples=unknown_targets[['game_id','receiver_player_id','week']].head(5).to_dict('records')
        print(f'WARNING: {len(unknown_targets)} unclassified receiver targets excluded; examples: {examples}',file=sys.stderr)
    targets=targets[targets.pos.isin(['RB','WR','TE'])]
    targets['yards']=pd.to_numeric(targets.receiving_yards,errors='coerce')
    # Negative completed-play yardage must count. Missing completed-play
    # yardage is an error, not a zero-yard result.
    completed=targets[pd.to_numeric(targets.complete_pass,errors='coerce')==1]
    if completed.yards.isna().any():
        raise RuntimeError('Completed receptions have missing receiving yards; refusing to publish')
    targets['yards']=targets['yards'].fillna(0)
    targets['attempts']=1
    targets['redzone']=pd.to_numeric(targets.yardline_100,errors='coerce').between(1,20).astype(int)
    player_targets=targets.groupby(['posteam','pid']).size().to_dict()
    team_targets=targets.groupby('posteam').size().to_dict()
    defense_position_targets=targets.groupby(['defteam','pos']).size().to_dict()
    defense_position_yards=targets.groupby(['defteam','pos']).yards.sum().to_dict()
    # Independent aggregation cross-check, grouped per actual defense/game/position.
    # Reject duplicate source play identifiers rather than double-counting.
    if 'play_id' in plays.columns:
        keyed=plays.dropna(subset=['play_id'])
        if keyed.duplicated(['game_id','play_id']).any():
            raise RuntimeError('Duplicate PBP game/play identifiers; refusing to publish')
    per_game_position=targets.groupby(['defteam','game_id','pos'],dropna=False).yards.sum()
    check_position=per_game_position.groupby(level=[0,2]).sum().to_dict()
    for key,total in defense_position_yards.items():
        if abs(float(total)-float(check_position.get(key,float('nan'))))>1e-8:
            raise RuntimeError(f'Defensive receiving-yards reconciliation failed for {key}')

    defense_position_rz_targets=targets.groupby(['defteam','pos']).redzone.sum().to_dict()
    player_rz_targets=targets.groupby(['posteam','pid']).redzone.sum().to_dict()
    # Yardage/reception prop inputs: recorded plays only, with separate defensive
    # positional splits. These are historical per-game averages, not betting lines.
    def metric_group(data, keys, col):
        return data.groupby(keys)[col].sum().to_dict() if not data.empty else {}
    rushes=official_rush_attempts(plays)
    rushes=rushes[rushes.rusher_player_id.notna()].copy()
    rushes['pid']=rushes.rusher_player_id.astype(str)
    rushes['pos']=[play_position(pid,w) for pid,w in zip(rushes.pid,rushes.week)]
    unknown_rushes=rushes[~rushes.pos.isin(['QB','RB','WR','TE'])]
    if not unknown_rushes.empty:
        examples=unknown_rushes[['game_id','rusher_player_id','week']].head(5).to_dict('records')
        print(f'WARNING: {len(unknown_rushes)} unclassified rushes excluded; examples: {examples}',file=sys.stderr)
    rushes=rushes[rushes.pos.isin(['QB','RB','WR','TE'])]
    rushes['yards']=pd.to_numeric(rushes.rushing_yards,errors='coerce').fillna(0) if 'rushing_yards' in rushes else 0
    rushes['attempts']=1
    player_rush_yards=metric_group(rushes,['posteam','pid'],'yards')
    player_carries=metric_group(rushes,['posteam','pid'],'attempts')
    defense_rush_yards=metric_group(rushes,['defteam','pos'],'yards')
    defense_rush_attempts=metric_group(rushes,['defteam','pos'],'attempts')
    targets['receptions']=pd.to_numeric(targets.complete_pass,errors='coerce').fillna(0).clip(0,1) if 'complete_pass' in targets else 0
    player_rec_yards=metric_group(targets,['posteam','pid'],'yards')
    player_receptions=metric_group(targets,['posteam','pid'],'receptions')
    defense_receptions=metric_group(targets,['defteam','pos'],'receptions')
    passes=official_pass_attempts(plays)
    passes=passes[passes.passer_player_id.notna()].copy() if 'passer_player_id' in passes else pd.DataFrame()
    if not passes.empty:
        passes['pid']=passes.passer_player_id.astype(str)
        passes['yards']=pd.to_numeric(passes.passing_yards,errors='coerce').fillna(0) if 'passing_yards' in passes else 0
        passes['attempts']=1
    player_pass_yards=metric_group(passes,['posteam','pid'],'yards')
    player_pass_attempts=metric_group(passes,['posteam','pid'],'attempts')
    defense_pass_yards=metric_group(passes,['defteam'],'yards')
    defense_pass_attempts=metric_group(passes,['defteam'],'attempts')
    # Last-five observed player games. Source: the same nflverse PBP as the averages.
    # Never manufacture game bars from rolling averages.
    per_game = {}
    for source, field, metric in ((passes, 'passYards', 'yards'),
                                  (rushes, 'rushYards', 'yards'),
                                  (targets, 'recYards', 'yards'),
                                  (targets, 'receptions', 'receptions'),
                                  (passes, 'passAttempts', 'attempts'),
                                  (rushes, 'rushAttempts', 'attempts'),
                                  (targets, 'targets', 'attempts'),
                                  (targets, 'rzTargets', 'redzone')):
        if source.empty:
            continue
        grouped = source.groupby(['posteam', 'pid', 'game_id'])[metric].sum()
        for (tm, player_id, gid), value in grouped.items():
            key = (str(tm), str(player_id), str(gid))
            per_game.setdefault(key, {})[field] = int(value)
    if not events.empty:
        for (tm, player_id, gid), count in events.groupby(['team','player_id','game_id']).size().items():
            key=(str(tm),str(player_id),str(gid))
            per_game.setdefault(key,{})['rzChances']=int(count)
    game_weeks = (plays[['game_id', 'week']].drop_duplicates('game_id')
                  .set_index('game_id')['week'].to_dict())
    player_game_series = {}
    for (tm, player_id, gid), metrics in per_game.items():
        player_game_series.setdefault((tm, player_id), []).append({
            'week': int(game_weeks[gid]), 'gameId': gid,
            **{field:metrics.get(field,0) for field in ('passYards','rushYards','recYards',
               'receptions','passAttempts','rushAttempts','targets','rzTargets','rzChances')}})
    for key, games_list in player_game_series.items():
        games_list.sort(key=lambda g: (g['week'], g['gameId']))
        player_game_series[key] = games_list[-WINDOW:]
    # Include zero-production TEAM games in the chart only as team-game
    # observations, not proof the player took the field. Keep this distinction
    # explicit until verified per-player snap participation is available.
    team_game_index={}
    for row in plays[['posteam','game_id','week']].drop_duplicates().itertuples(index=False):
        team_game_index.setdefault(str(row.posteam),[]).append((int(row.week),str(row.game_id)))
    for tm in team_game_index:
        team_game_index[tm]=sorted(team_game_index[tm])[-WINDOW:]
    for (tm,pid),games_list in list(player_game_series.items()):
        observed={g['gameId']:g for g in games_list}
        player_game_series[(tm,pid)]=[
            observed.get(gid,{'week':w,'gameId':gid,'passYards':0,
                              'rushYards':0,'recYards':0,'receptions':0,
                              'passAttempts':0,'rushAttempts':0,'targets':0,'rzTargets':0,'rzChances':0})
            for w,gid in team_game_index.get(tm,[])]
    # Defense-wide audit: include every club that has played, not just teams
    # appearing in this week's player matchup cards.
    audit_metrics={
      'pass_yards':(passes,'yards',None),
      'pass_attempts':(passes,'attempts',None),
      'rush_yards':(rushes,'yards','pos'),
      'rush_attempts':(rushes,'attempts','pos'),
      'rec_yards':(targets,'yards','pos'),
      'targets':(targets,None,'pos'),
      'receptions':(targets,'receptions','pos'),
      'redzone_targets':(targets,'redzone','pos')
    }
    audit_rows=[]
    for defense,dg in sorted(defense_games.items()):
        if dg<=0: continue
        for position in ('QB','RB','WR','TE'):
            record={'defense':defense,'position':position,'games':int(dg)}
            for metric,(source,col,poscol) in audit_metrics.items():
                if poscol is None and position!='QB': continue
                if poscol is not None and position=='QB' and metric not in ('rush_yards','rush_attempts'): continue
                subset=source[source.defteam==defense]
                if poscol is not None: subset=subset[subset[poscol]==position]
                # Cross-check direct play totals against independently grouped
                # game totals. Both use the same nflverse source, not an
                # external NFL box-score provider.
                if col is None:
                    direct=int(len(subset))
                    by_game=int(subset.groupby('game_id').size().sum())
                else:
                    direct=float(subset[col].sum())
                    by_game=float(subset.groupby('game_id')[col].sum().sum())
                if abs(direct-by_game)>1e-8:
                    raise RuntimeError(f'Defense audit mismatch: {defense} {position} {metric}')
                record[metric+'_total']=direct
                record[metric+'_per_game']=mean(direct/dg)
            record['anytime_td_per_game']=mean(float(player_td.get((defense,position),0))/dg)
            audit_rows.append(record)
    if len(defense_games)!=32 or len(audit_rows)!=128:
        raise RuntimeError(f'Incomplete defense coverage: {len(defense_games)} teams / {len(audit_rows)} position records; refusing publication')
    audit={'season':SEASON,'week':week,'scope':'full_season','sample_basis':'season_to_date','lookback_games':max(defense_games.values()) if defense_games else 0,
           'source':'nflverse PBP','independent_external_source_verified':False,
           'verification':'INTERNAL_RECONCILIATION_ONLY',
           'definitions':'Defensive rates use each defense\'s full regular season (completed season-to-date games before this week); positional receiving/rushing rates aggregate players at the listed position.',
           'classification_exclusions':{'receiver_targets':int(len(unknown_targets)),'rushes':int(len(unknown_rushes))},
           'rows':audit_rows}
    # Last-three-team-games usage, sourced from the same completed PBP.
    last_games=plays[['posteam','game_id','week']].drop_duplicates().sort_values('week').groupby('posteam').tail(3)
    last_keys=pd.MultiIndex.from_frame(last_games[['posteam','game_id']])
    last_counts=last_games.groupby('posteam').game_id.nunique().to_dict()
    def last_three_team_games(source):
        if source.empty:return source
        keys=pd.MultiIndex.from_frame(source[['posteam','game_id']])
        return source[keys.isin(last_keys)].copy()
    last_targets=last_three_team_games(targets)
    last_rushes=last_three_team_games(rushes)
    last_passes=last_three_team_games(passes)
    last_target_counts=last_targets.groupby(['posteam','pid']).size().to_dict()
    last_carry_counts=last_rushes.groupby(['posteam','pid']).size().to_dict()
    last_pass_counts=last_passes.groupby(['posteam','pid']).size().to_dict() if not last_passes.empty else {}
    last_rec_yards=metric_group(last_targets,['posteam','pid'],'yards')
    last_rush_yards=metric_group(last_rushes,['posteam','pid'],'yards')
    last_pass_yards=metric_group(last_passes,['posteam','pid'],'yards')
    last_catches=metric_group(last_targets,['posteam','pid'],'receptions')
    # Context for strength of opponents faced; not a calibrated adjustment.
    def faced_offenses(defense):
        return plays.loc[plays.defteam==defense,'posteam'].dropna().astype(str).unique()
    def opponent_baseline(defense,position,kind):
        foes=faced_offenses(defense)
        if len(foes)<2:return None
        source={'PASS':passes,'RUSH':rushes,'REC':targets,'CATCH':targets}[kind]
        if source.empty:return None
        subset=source[source.posteam.isin(foes)]
        if kind in ('RUSH','REC','CATCH'):subset=subset[subset.pos==position]
        col='receptions' if kind=='CATCH' else 'yards'
        sums=subset.groupby('posteam')[col].sum().to_dict()
        values=[sums.get(t,0)/offense_games[t] for t in foes if offense_games.get(t)]
        return mean(sum(values)/len(values)) if values else None
    # Defensive context uses all completed games this season. Recent five games
    # remain a separate diagnostic; opponent adjustments use the full season.
    defense_recent={}
    defense_efficiency={}
    defense_opponent_adjusted={}
    for kind,source,col in [('PASS',passes,'yards'),('RUSH',rushes,'yards'),('REC',targets,'yards'),('CATCH',targets,'receptions')]:
        if source.empty:continue
        keys=['defteam','game_id']+(['pos'] if kind!='PASS' else [])
        grouped=source.groupby(keys,dropna=False)[col].sum().reset_index()
        # Include zero-output games in denominators by starting with the
        # defense's verified completed games, not only games with events.
        for defense,defgames in played.groupby('defteam'):
            game_ids=set(defgames.game_id.astype(str))
            positions=['QB'] if kind=='PASS' else ['QB','RB','WR','TE']
            for position in positions:
                sub=grouped[grouped.defteam==defense]
                if kind!='PASS':sub=sub[sub.pos==position]
                sums=dict(zip(sub.game_id.astype(str),sub[col].astype(float)))
                ordered=plays[(plays.defteam==defense)&(plays.game_id.astype(str).isin(game_ids))][['game_id','week']].drop_duplicates().sort_values(['week','game_id'])
                vals=[sums.get(str(gid),0.0) for gid in ordered.game_id]
                if not vals:continue
                k=(str(defense),position,kind)
                defense_recent[k]=round(sum(vals[-5:])/len(vals[-5:]),3)
                season_allowed=sum(vals)/len(vals)
                # Opponent baseline is contextual, not a schedule-adjusted
                # prediction. Do not divide by zero or imply calibration.
                opponent=opponent_baseline(defense,position,kind)
                defense_opponent_adjusted[k]=round(season_allowed/opponent,3) if opponent is not None and opponent>0 else None
                if kind=='PASS':
                    attempts=float(defense_pass_attempts.get(str(defense),0))
                    defense_efficiency[k]=round(float(defense_pass_yards.get(str(defense),0))/attempts,3) if attempts>0 else None
                elif kind=='REC':
                    attempts=float(defense_position_targets.get((str(defense),position),0))
                    defense_efficiency[k]=round(float(defense_position_yards.get((str(defense),position),0))/attempts,3) if attempts>0 else None
    # PFR snap records identify players by PFR ID, not GSIS ID. Join only
    # through an explicit roster PFR identifier; never fuzzy-match names.
    snap_share_by_player={}
    snap_weeks_by_player={}
    if snap_counts is not None and not snap_counts.empty and 'pfr_id' in roster.columns and 'pfr_player_id' in snap_counts.columns and {'season','week','offense_pct','team'}.issubset(snap_counts.columns):
        required(snap_counts,['season','week','team','pfr_player_id','offense_pct'],'snap counts')
        snap=snap_counts.copy()
        snap=snap[(pd.to_numeric(snap.season,errors='coerce')==SEASON)&
                  pd.to_numeric(snap.week,errors='coerce').between(1,week-1)]
        snap['offense_pct']=pd.to_numeric(snap.offense_pct,errors='coerce')
        snap=snap[snap.offense_pct.between(0,100)]
        mapping=roster[['gsis_id','pfr_id']].dropna().copy()
        mapping['pfr_id']=mapping.pfr_id.astype(str)
        mapping=mapping.drop_duplicates('pfr_id',keep=False)
        snap=snap.merge(mapping,left_on='pfr_player_id',right_on='pfr_id',how='inner')
        if not snap.empty:
            positive=snap[snap.offense_pct>0]
            snap_weeks_by_player={(str(t),str(pid)):set(int(w) for w in group.week)
                for (t,pid),group in positive.groupby(['team','gsis_id'])}
            snap_share_by_player={(str(t),str(pid)):mean(v) for (t,pid),v in
                positive.groupby(['team','gsis_id']).offense_pct.mean().items()}
    # Actual appearances: positive offensive snaps, including zero-yard games.
    appearance_games={}
    if snap_counts is not None and not snap_counts.empty and 'pfr_id' in roster.columns and {'season','week','offense_pct','team','pfr_player_id'}.issubset(snap_counts.columns):
        all_snaps=snap_counts.copy()
        all_snaps=all_snaps[(pd.to_numeric(all_snaps.season,errors='coerce')==SEASON)&
            (pd.to_numeric(all_snaps.week,errors='coerce')<week)]
        all_snaps['offense_pct']=pd.to_numeric(all_snaps.offense_pct,errors='coerce')
        all_snaps=all_snaps[all_snaps.offense_pct>0]
        id_map=roster[['gsis_id','pfr_id']].dropna().drop_duplicates('pfr_id',keep=False)
        all_snaps=all_snaps.merge(id_map,left_on='pfr_player_id',right_on='pfr_id',how='inner')
        for (tm,pid),group in all_snaps.groupby(['team','gsis_id']):
            appearance_games[(str(tm),str(pid))]=set(int(w) for w in group.week)
    # Independently aggregate all completed season games for player statistics.
    season_plays=eligible.copy()
    season_player_stats={}
    for pid_col,flag,yards_col,yards_key,attempt_key in (
        ('passer_player_id','pass_attempt','passing_yards','passYards','passAttempts'),
        ('rusher_player_id','rush_attempt','rushing_yards','rushYards','rushAttempts'),
        ('receiver_player_id','pass_attempt','receiving_yards','recYards','targets')):
        required(season_plays,[pid_col,flag,yards_col],'season player statistics')
        source=official_pass_attempts(season_plays) if attempt_key=='passAttempts' else official_rush_attempts(season_plays) if attempt_key=='rushAttempts' else season_plays[pd.to_numeric(season_plays[flag],errors='coerce').eq(1)]
        sub=source[source[pid_col].notna()].copy()
        sub['pid']=sub[pid_col].astype(str)
        sub['yards']=pd.to_numeric(sub[yards_col],errors='coerce').fillna(0)
        sub['attempts']=1
        sub['receptions']=pd.to_numeric(sub.complete_pass,errors='coerce').fillna(0).clip(0,1) if attempt_key=='targets' else 0
        for (tm,pid,w),g in sub.groupby(['posteam','pid','week']):
            entry=season_player_stats.setdefault((str(tm),str(pid),int(w)),{})
            entry[yards_key]=float(g.yards.sum())
            entry[attempt_key]=int(len(g))
            if attempt_key=='targets':entry['receptions']=int(g.receptions.sum())
    # Passing touchdowns: one credited to the passer on each actual TD pass.
    required(season_plays,['pass_touchdown','passer_player_id'],'passing touchdown statistics')
    td_plays=season_plays[(pd.to_numeric(season_plays.pass_touchdown,errors='coerce')==1)&season_plays.passer_player_id.notna()].copy()
    td_plays['pid']=td_plays.passer_player_id.astype(str)
    for (tm,pid,w),g in td_plays.groupby(['posteam','pid','week']):
        entry=season_player_stats.setdefault((str(tm),str(pid),int(w)),{})
        entry['passTDs']=int(len(g))
    add_anytime_touchdowns(season_player_stats,season_plays)
    defense_pass_tds=td_plays.groupby('defteam').size().to_dict()
    # Optional nflverse air-yards signal: target-level air yards, not routes run.
    # Missing columns remain unavailable instead of being filled with invented zeroes.
    air_by_player={}
    if 'air_yards' in season_plays.columns:
        air=season_plays[(pd.to_numeric(season_plays.pass_attempt,errors='coerce')==1)&season_plays.receiver_player_id.notna()].copy()
        air['air_yards']=pd.to_numeric(air.air_yards,errors='coerce')
        air=air.dropna(subset=['air_yards'])
        if not air.empty:
            air_by_player={(str(tm),str(pid)):float(g.air_yards.sum()) for (tm,pid),g in air.groupby(['posteam','receiver_player_id'])}
    # Passing attempts prove QB participation even when PFR snap IDs do not
    # reconcile with nflverse GSIS roster IDs. Do not infer appearances
    # from team games or zero-production bye/inactive weeks.
    # Actual carries/targets also prove skill-player participation if PFR IDs fail to join.
    add_pbp_verified_skill_appearances(appearance_games,season_player_stats,pos_by_id)
    for (tm,pid,w),stats in season_player_stats.items():
        if stats.get('passAttempts',0)>0 and pos_by_id.get(pid)=='QB':
            appearance_games.setdefault((tm,pid),set()).add(w)
    game_lookup={(str(row.posteam),int(row.week)):str(row.game_id)
        for row in season_plays[['posteam','week','game_id']].drop_duplicates().itertuples(index=False)}
    # Use real opponent slate and only players whose latest roster team matches it.
    roster_team=dict(zip(roster.gsis_id.astype(str),roster.team.astype(str)))
    slate_teams=set(slate.home_team.astype(str)) | set(slate.away_team.astype(str))
    injury_diagnostics=diagnose_injury_feed(injuries,SEASON,week,slate_teams,roster_team)
    # Never apply a practice or designation from a former team or an unknown
    # GSIS identity. Missing records mean UNKNOWN, not cleared/active.
    injury_records=trusted_injury_rows(injuries,SEASON,week,roster_team)
    injury_status=availability(injury_records,week)
    practice_status=practice_flags(injury_records,week)
    current_live=live_injury_reports(live_injuries,roster_team,slate,SEASON,week)
    # Only negative designations are supplemental evidence. Neither a missing
    # report nor an Active label clears a stronger existing restriction.
    severity={'QUESTIONABLE':1,'DOUBTFUL':2,'OUT':3}
    for pid, report in current_live.items():
        prior=injury_status.get(pid)
        if severity[report['status']] >= severity.get(prior,0):
            injury_status[pid]=report['status']
    if live_injuries is not None:
        diagnostics=live_injuries.get('diagnostics',{}) if isinstance(live_injuries,dict) else {}
        diagnostics=dict(diagnostics) if isinstance(diagnostics,dict) else {'status':'unavailable'}
        diagnostics['applied_reports']=len(current_live)
        injury_diagnostics['live_source']={'reports':current_live,'diagnostics':diagnostics}
    weekly_diagnostics={'source_rows':0,'latest_week':None,'status_column':False}
    if weekly_rosters is not None and not weekly_rosters.empty and {'gsis_id','week'}.issubset(weekly_rosters.columns):
        wr=weekly_rosters.copy()
        if 'season' in wr:
            wr=wr[pd.to_numeric(wr.season,errors='coerce')==SEASON]
        wr=wr[pd.to_numeric(wr.week,errors='coerce')<=week]
        if not wr.empty:
            latest_week=int(pd.to_numeric(wr.week,errors='coerce').max())
            wr=wr[pd.to_numeric(wr.week,errors='coerce')==latest_week]
            weekly_diagnostics={'source_rows':len(wr),'latest_week':latest_week,'status_column':'status' in wr.columns,'status_counts':wr.status.fillna('MISSING').astype(str).value_counts().head(30).to_dict() if 'status' in wr.columns else {}}
            if 'status' in wr.columns:
                roster_status.update(dict(zip(wr.gsis_id.astype(str),wr.status.fillna('').astype(str).str.upper().str.strip())))
    injury_diagnostics['report_status_counts']=injury_diagnostics['current_week_report_status_counts']
    # NFL weekly roster codes: ACT active roster, RES reserve, DEV practice squad.
    # ACT is roster membership only, not game-day clearance.
    weekly_roster_codes={}
    if weekly_rosters is not None and not weekly_rosters.empty and {'gsis_id','week','status'}.issubset(weekly_rosters.columns):
        wr=weekly_rosters.copy()
        if 'season' in wr: wr=wr[pd.to_numeric(wr.season,errors='coerce')==SEASON]
        wr=wr[pd.to_numeric(wr.week,errors='coerce')<=week]
        if not wr.empty:
            wr=wr.sort_values('week').drop_duplicates('gsis_id',keep='last')
            weekly_roster_codes=dict(zip(wr.gsis_id.astype(str),wr.status.fillna('').astype(str).str.upper().str.strip()))
    # Jersey numbers from nflverse weekly roster snapshots, keyed by GSIS player ID.
    jersey_by_player={}
    if weekly_rosters is not None and not weekly_rosters.empty and {'gsis_id','week','jersey_number'}.issubset(weekly_rosters.columns):
        jerseys=weekly_rosters.copy()
        if 'season' in jerseys: jerseys=jerseys[pd.to_numeric(jerseys.season,errors='coerce')==SEASON]
        jerseys=jerseys[pd.to_numeric(jerseys.week,errors='coerce')<=week]
        jerseys=jerseys.sort_values('week').dropna(subset=['gsis_id','jersey_number']).drop_duplicates('gsis_id',keep='last')
        for _,jr in jerseys.iterrows():
            try:
                number=int(jr.jersey_number)
                if 0<=number<=99: jersey_by_player[str(jr.gsis_id)]=number
            except (ValueError,TypeError,OverflowError):
                pass
    nonactive_codes={'RES','DEV','CUT','RET','EXE','TRD','TRT'}
    # Possible returnees: previously snap-verified skill players absent from the
    # latest completed team game. Active roster is NOT confirmation of game-day play.
    possible_returnees={}
    for (tm,pid), played_weeks in appearance_games.items():
        if pos_by_id.get(pid) not in ('RB','WR','TE') or roster_team.get(pid)!=tm:
            continue
        team_weeks=sorted(w for (team_code,w) in game_lookup if team_code==tm and w<week)
        if not team_weeks or team_weeks[-1] in played_weeks:
            continue
        if len([w for w in played_weeks if w<team_weeks[-1]])<2:
            continue
        if injury_status.get(pid)=='OUT' or roster_status.get(pid,'') in unavailable_roster or weekly_roster_codes.get(pid) in nonactive_codes:
            continue
        possible_returnees.setdefault(tm,[]).append({'player':roster_names.get(str(pid),str(pid)),
            'position':pos_by_id[pid],'lastPlayedWeek':max(w for w in played_weeks if w<team_weeks[-1]),
            'status':'POSSIBLE_RETURN_NOT_CONFIRMED'})
    result=[]
    excluded={'out_report':0,'unavailable_roster':0,'nonactive_weekly_roster':0}
    for _,game in slate.iterrows():
        for team,opp in [(game.home_team,game.away_team),(game.away_team,game.home_team)]:
            team=str(team);opp=str(opp)
            og=offense_games.get(team,0); dg=defense_games.get(opp,0)
            games=og
            if games<3 or not team_events.get(team): continue
            # Candidate pool must cover every snap-verified skill player,
            # not just players with red-zone events. The old RZ-only pool
            # silently dropped receivers and tight ends with no RZ touches.
            players=events[events.team==team].drop_duplicates('player_id').copy()
            existing_ids=set(players.player_id.astype(str))
            extra_ids=[pid for (tm,pid),weeks_played in appearance_games.items()
                       if tm==team and weeks_played
                       and pos_by_id.get(pid) in ('QB','RB','WR','TE')
                       and roster_team.get(pid)==team and pid not in existing_ids]
            if extra_ids:
                extra=pd.DataFrame([{
                    'player_id':pid,
                    'player':roster_names.get(str(pid),str(pid)),
                    'pos':pos_by_id[pid]} for pid in extra_ids])
                players=pd.concat([players,extra],ignore_index=True)
            for _,p in players.iterrows():
                pid=p.player_id;position=p.pos
                if roster_team.get(pid)!=team: continue
                if injury_status.get(pid)=='OUT':
                    excluded['out_report']+=1
                    continue
                if roster_status.get(pid,'') in unavailable_roster:
                    excluded['unavailable_roster']+=1
                    continue
                if weekly_roster_codes.get(pid) in nonactive_codes:
                    excluded['nonactive_weekly_roster']+=1
                    continue
                if dg<1: continue  # No opponent position red-zone events is zero, not missing player eligibility
                # All-team season totals are player-ID scoped. Retain a
                # separate current-team sample for role and eligibility.
                season_series=verified_player_season(pid,appearance_games,season_player_stats,game_lookup)
                if not season_series:continue
                current_series=[g for g in season_series if g['team']==team]
                if not current_series:continue
                current_pg=len(current_series)
                last_series=season_series[-WINDOW:]
                current_recent=current_series[-3:]
                def avg(key,series):
                    return mean(sum(float(g[key]) for g in series)/len(series))
                pg=len(season_series)
                share=100*player_events.get((team,pid),0)/team_events[team]
                health=injury_status.get(pid,'ROSTER_ACTIVE' if weekly_roster_codes.get(pid)=='ACT' else 'UNVERIFIED')
                result.append({'player_id':pid,'availability':health,'player':roster_names.get(str(pid),str(p.player)),'jersey_number':jersey_by_player.get(pid),'pos':position,'team':team,'opp':opp,
                    'games':current_pg,'teamGames':og,'playerAppearancesVerified':True,
                    'currentTeamGamesPlayed':current_pg,'currentTeamLast5GamesPlayed':min(WINDOW,current_pg),
                    'possibleReturningTeammates':[x for x in possible_returnees.get(team,[]) if x['player']!=roster_names.get(str(pid),str(p.player))],
                    'teamPassAttemptsPerGame':mean(team_pass_attempts[team]/og) if og>0 and team in team_pass_attempts else None,
                    'teamPassAttemptsSource':'VERIFIED_COMPLETED_PBP' if og>0 and team in team_pass_attempts else 'UNAVAILABLE',
                    'teamTargetsTotal':int(team_targets.get(team,0)),
                    'teamRzChancesTotal':int(team_events.get(team,0)),
                    'tdallowed':mean(player_td.get((opp,position),0)/dg),
                    'rzallowed':mean(def_opp.get((opp,position),0)/dg),
                    'rzshare':mean(share),'playerRz':mean(player_events.get((team,pid),0)/og),
                    'defRecYardsAllowed':mean(defense_position_yards.get((opp,position),0)/dg) if receiving_available and position!='QB' else None,
                    'defTargetsAllowed':mean(defense_position_targets.get((opp,position),0)/dg) if position!='QB' else None,
                    'defRzTargetsAllowed':mean(defense_position_rz_targets.get((opp,position),0)/dg) if position!='QB' else None,
                    'playerTargets':avg('targets',season_series) if position!='QB' else None,
                    'playerTargetShare':mean(100*player_targets.get((team,pid),0)/team_targets[team]) if position!='QB' and team_targets.get(team,0)>0 else None,
                    'playerRzTargets':mean(player_rz_targets.get((team,pid),0)/og) if position!='QB' else None,
                    'snapShare':snap_share_by_player.get((team,pid)),
                    'airYardsPerGame':mean(air_by_player[(team,pid)]/current_pg) if position!='QB' and (team,pid) in air_by_player else None,
                    'routeParticipation':None,  # Not available in current PBP + roster inputs.

                    'last5GameStats':last_series,
                    'statDefinitions':'NFL official attempts: sacks excluded from pass attempts; QB kneeldowns included in rushing; two-point tries excluded',
                    'seasonGameStats':season_series,  # All completed player appearances; pregame only.
                    'seasonGamesPlayed':len(season_series),'last5GamesPlayed':len(last_series),
                    'seasonAverages':{k:avg(k,season_series) for k in ('passYards','passAttempts','rushYards','rushAttempts','recYards','receptions','targets','passTDs','rushTDs','recTDs')},
                    'last5Averages':{k:avg(k,last_series) for k in ('passYards','passAttempts','rushYards','rushAttempts','recYards','receptions','targets','rushTDs','recTDs')},
                    'gameSampleDefinition':'snap_verified_player_appearances',
                    'seasonHistoryScope':'all_teams_verified_appearances',
                    'playerPassTDs':avg('passTDs',season_series) if position=='QB' else None,
                    'playerRushTDs':avg('rushTDs',season_series),
                    'playerRecTDs':avg('recTDs',season_series),
                    'playerAnytimeTDs':mean(sum(g['rushTDs']+g['recTDs'] for g in season_series)/pg),
                    'recent3AnytimeTDs':mean(sum(g['rushTDs']+g['recTDs'] for g in season_series[-3:])/len(season_series[-3:])),
                    'defPassTDsAllowed':mean(defense_pass_tds.get(opp,0)/dg) if position=='QB' else None,
                    'recent3PassTDs':avg('passTDs',current_recent) if position=='QB' else None,
                    'playerPassYards':avg('passYards',season_series) if position=='QB' else None,
                    'playerPassAttempts':avg('passAttempts',season_series) if position=='QB' else None,
                    'defPassYardsAllowed':mean(defense_pass_yards.get(opp,0)/dg) if position=='QB' else None,
                    'defPassAttemptsAllowed':mean(defense_pass_attempts.get(opp,0)/dg) if position=='QB' else None,
                    'playerRushYards':avg('rushYards',season_series),
                    'playerCarries':avg('rushAttempts',season_series),
                    'defRushYardsAllowed':mean(defense_rush_yards.get((opp,position),0)/dg),
                    'defRushAttemptsAllowed':mean(defense_rush_attempts.get((opp,position),0)/dg),
                    'playerRecYards':avg('recYards',season_series) if position!='QB' else None,
                    'playerReceptions':avg('receptions',season_series) if position!='QB' else None,
                    'defReceptionsAllowed':mean(defense_receptions.get((opp,position),0)/dg) if position!='QB' else None,
                    'recent3Games':len(current_recent),
                    'recent3Targets':avg('targets',current_recent),
                    'recent3Carries':avg('rushAttempts',current_recent),
                    'recent3PassAttempts':avg('passAttempts',current_recent) if position=='QB' else None,
                    'recent3PassYards':avg('passYards',current_recent) if position=='QB' else None,
                    'recent3RushYards':avg('rushYards',current_recent),
                    'recent3RecYards':avg('recYards',current_recent) if position!='QB' else None,
                    'recent3Receptions':avg('receptions',current_recent) if position!='QB' else None,
                    'defenseRecent5':{kind:defense_recent.get((opp,position,kind)) for kind in ('PASS','RUSH','REC','CATCH')},
                    'defenseOpponentRatio':{kind:defense_opponent_adjusted.get((opp,position,kind)) for kind in ('PASS','RUSH','REC','CATCH')},
                    'defenseYardsPerAttempt':defense_efficiency.get((opp,position,'PASS')) if position=='QB' else None,
                    'defenseYardsPerTarget':defense_efficiency.get((opp,position,'REC')) if position!='QB' else None,
                    'opponentOffenseBaselinePass':opponent_baseline(opp,position,'PASS') if position=='QB' else None,
                    'opponentOffenseBaselineRush':opponent_baseline(opp,position,'RUSH'),
                    'opponentOffenseBaselineRec':opponent_baseline(opp,position,'REC') if position!='QB' else None,
                    'opponentOffenseBaselineCatch':opponent_baseline(opp,position,'CATCH') if position!='QB' else None,
                    'injuryReportStatus':injury_status.get(pid,'NOT_REPORTED'),
                    'injuryReportStage':injury_diagnostics['report_stage'],
                    'gameDayAvailability':'UNVERIFIED',
                    'injuryPracticeStatus':practice_status.get(pid,'NOT_REPORTED'),
                    'goalLine5':mean(player_inside5.get((team,pid),0)/current_pg),
                    'recentRz2':mean(recent_player_events.get((team,pid),0)/recent_offense_games[team]) if recent_offense_games.get(team,0)>0 else None,
                    'recentRz2Games':int(recent_offense_games.get(team,0)),
                    'odds':'','prob':'','market':'ATD',
                    'notes':f'Availability: {health} (ROSTER_ACTIVE means listed on active roster, NOT cleared for game day; UNVERIFIED does not mean active). nflverse play-by-play; {SEASON} weeks 1-{week-1} for season averages, with recent form limited to last {WINDOW} recorded games; red-zone rushes + intended targets; position verified by roster; no odds or calibrated TD probability. Player RZ share is share of recorded team red-zone rushes and intended targets (not all plays). Goal-line metric counts recorded rushes and intended targets from opponent 5 or closer per player appearance; informational only, not part of the ranking score.'})
    if not result: raise RuntimeError('No matchup records passed source and sample validation')
    apply_starter_context(result,SEASON,week)
    roster_players=display_roster_players(roster,weekly_rosters,slate,SEASON,week,now,
        existing_records=result,injury_status=injury_status,practice_status=practice_status)
    for row in result+roster_players:
        report=current_live.get(str(row['player_id']))
        if report is None:
            continue
        row['injuryReportStatus']=injury_status[str(row['player_id'])]
        if row['availability'] not in {'OUT','INACTIVE','IR','PUP','NFI','SUSPENDED','RES','DEV'}:
            row['availability']=row['injuryReportStatus']
        row['injuryEvidence']={**report,'effectiveStatus':row['availability']}
    # A sourced starter may be a roster-only player with no model history.
    # Apply that same game-scoped confirmation across both display cohorts.
    apply_starter_context(result+roster_players,SEASON,week)
    depth_rosters=roster.to_dict('records')
    if weekly_rosters is not None and not weekly_rosters.empty and {'gsis_id','week','team'}.issubset(weekly_rosters.columns):
        current_weekly=weekly_rosters.copy()
        if 'season' in current_weekly:current_weekly=current_weekly[pd.to_numeric(current_weekly.season,errors='coerce').eq(SEASON)]
        current_weekly=current_weekly[pd.to_numeric(current_weekly.week,errors='coerce').eq(week)]
        depth_rosters+=current_weekly.to_dict('records')
    depth_diagnostics=apply_depth_chart_context(result+roster_players,depth_rosters,depth_charts,SEASON)
    result.sort(key=lambda r:(r['team'],r['pos'],r['player']))
    (OUT/'defense_stats_audit.json.tmp').write_text(json.dumps(audit,indent=2))
    return result, {'season':SEASON,'week':week,'generated_at':now.isoformat(),
                    'matchups':len(result),'source':'nflverse play-by-play and rosters',
                    'rosterPlayers':roster_players,'display_roster_count':len(roster_players),
                    'depthChartDiagnostics':depth_diagnostics,
                    'odds_source':None,'probability_model':None,
                    'lookback_games':max(defense_games.values()) if defense_games else 0,'defense_scope':'full_season','sample_basis':'season_to_date','availability_diagnostics':{'injuries':injury_diagnostics,'weekly_rosters':weekly_diagnostics,'excluded':excluded,'unverified_output':sum(r['availability']=='UNVERIFIED' for r in result)},'injury_policy':'Exact GSIS ID and current team required; official OUT excluded; questionable/doubtful and practice LIMITED/DNP flagged separately. No game designation can mean report not yet published. Weekly ACT is roster membership only, never game-day clearance. Official inactives are unverified.','status':'ready'}

def main():
    now = datetime.now(timezone.utc)
    import nflreadpy as nfl
    pbp=frame(nfl.load_pbp([SEASON]))
    schedules=frame(nfl.load_schedules([SEASON]))
    rosters=frame(nfl.load_rosters([SEASON]))
    try:
        injuries=frame(nfl.load_injuries([SEASON]))
    except Exception as exc:
        print(f'Injury source unavailable; marking all statuses unverified: {exc}',file=sys.stderr)
        injuries=None
    try:
        weekly_rosters=frame(nfl.load_rosters_weekly([SEASON]))
    except Exception as exc:
        print(f'Weekly rosters unavailable: {exc}',file=sys.stderr)
        weekly_rosters=None
    try:
        snap_counts=frame(nfl.load_snap_counts([SEASON]))
    except Exception as exc:
        print(f'Snap counts unavailable; leaving snap share blank: {exc}',file=sys.stderr)
        snap_counts=None
    upcoming = upcoming_regular_games(schedules, now)
    target_week=int(upcoming.iloc[0].week) if not upcoming.empty else None
    target=upcoming[pd.to_numeric(upcoming.week,errors='coerce').eq(target_week)] if target_week is not None else upcoming
    depth_charts=fetch_depth_charts(set(target.home_team.astype(str))|set(target.away_team.astype(str)),SEASON,now=now)
    previous_live=None
    try:
        previous=json.loads((OUT/'status.json').read_text())
        previous_live=previous.get('availability_diagnostics',{}).get('injuries',{}).get('live_source')
    except (OSError,ValueError,TypeError,AttributeError):
        pass
    live_injuries=fetch_live_injuries(SEASON,target_week,target,rosters,now=now,previous=previous_live)
    result,meta=build(pbp,schedules,rosters,now=now,injuries=injuries,weekly_rosters=weekly_rosters,snap_counts=snap_counts,depth_charts=depth_charts,live_injuries=live_injuries)
    print('AVAILABILITY DIAGNOSTICS: '+json.dumps(meta['availability_diagnostics']))
    # Freeze each week's first published candidate set for honest, forward-only grading.
    # Never replace snapshots as subsequent results become known.
    history=OUT/'history'
    history.mkdir(exist_ok=True)
    snapshot=history/f'{SEASON}-week-{meta["week"]}.json'
    if not snapshot.exists():
        slate=schedules[(pd.to_numeric(schedules.season,errors='coerce')==SEASON)&(pd.to_numeric(schedules.week,errors='coerce')==meta['week'])&(schedules.game_type.astype(str).str.upper()=='REG')]
        first_day=pd.to_datetime(slate.gameday,errors='coerce',utc=True).min() if not slate.empty else pd.NaT
        if not pd.isna(first_day) and pd.Timestamp(now)<first_day:
            # Freeze the exact displayed rounded projections, not a future
            # recomputation with potentially changed model code.
            markets={'PASS':('playerPassYards','recent3PassYards','defPassYardsAllowed'),
                     'RUSH':('playerRushYards','recent3RushYards','defRushYardsAllowed'),
                     'REC':('playerRecYards','recent3RecYards','defRecYardsAllowed'),
                     'CATCH':('playerReceptions','recent3Receptions','defReceptionsAllowed')}
            def frozen_projection(row,kind):
                a,b,d=(row.get(key) for key in markets[kind])
                if a is None or float(a)<=0:return None
                a=float(a)
                blend=.7*a+.3*float(b) if b is not None else a
                factor=max(.85,min(1.15,float(d)/a)) if d is not None and float(d)>0 else 1
                return int(blend*(.75+.25*factor)+.5)
            frozen_players=[]
            for player in result:
                entry=dict(player)
                entry['frozen_projections']={kind:frozen_projection(entry,kind) for kind in markets
                    if not (kind=='PASS' and entry.get('pos')!='QB') and not (kind in ('REC','CATCH') and entry.get('pos')=='QB')}
                frozen_players.append(entry)
            snapshot.write_text(json.dumps({'season':SEASON,'week':meta['week'],'captured_at':meta['generated_at'],
                'players':frozen_players,'projection_model_version':'original-70-30-defense-v1',
                'capture_policy':'before first scheduled game day (UTC)'},indent=2))
            print(f'Froze pregame snapshot for Week {meta["week"]}')
        else:
            print(f'Skipped Week {meta["week"]} snapshot: first game day already started or schedule missing',file=sys.stderr)
    # Capture remaining games individually, even if the weekly snapshot was
    # created after Thursday. UTC game-day cutoff is deliberately conservative.
    # A separate immutable file is created for each eligible matchup.
    slate=schedules[(pd.to_numeric(schedules.season,errors='coerce')==SEASON)&(pd.to_numeric(schedules.week,errors='coerce')==meta['week'])&(schedules.game_type.astype(str).str.upper()=='REG')]
    for _,scheduled in slate.iterrows():
        game_day=pd.to_datetime(scheduled.gameday,errors='coerce',utc=True)
        if pd.isna(game_day) or pd.Timestamp(now)>=game_day:continue
        home,away=str(scheduled.home_team),str(scheduled.away_team)
        game_id=str(scheduled.game_id)
        path=history/f'{SEASON}-week-{meta["week"]}-game-{game_id}.json'
        if path.exists():continue
        candidates=[dict(p) for p in result if (p.get('team')==home and p.get('opp')==away) or (p.get('team')==away and p.get('opp')==home)]
        if not candidates:continue
        for player in candidates:
            frozen={}
            for kind,keys in {'PASS':('playerPassYards','recent3PassYards','defPassYardsAllowed'),
                              'RUSH':('playerRushYards','recent3RushYards','defRushYardsAllowed'),
                              'REC':('playerRecYards','recent3RecYards','defRecYardsAllowed'),
                              'CATCH':('playerReceptions','recent3Receptions','defReceptionsAllowed')}.items():
                if kind=='PASS' and player.get('pos')!='QB':continue
                if kind in ('REC','CATCH') and player.get('pos')=='QB':continue
                a,b,d=(player.get(key) for key in keys)
                if a is None or float(a)<=0:continue
                a=float(a)
                blend=.7*a+.3*float(b) if b is not None else a
                factor=max(.85,min(1.15,float(d)/a)) if d is not None and float(d)>0 else 1
                frozen[kind]=int(blend*(.75+.25*factor)+.5)
            player['frozen_projections']=frozen
        path.write_text(json.dumps({'season':SEASON,'week':meta['week'],'game_id':game_id,
            'captured_at':meta['generated_at'],'players':candidates,
            'projection_model_version':'original-70-30-defense-v1',
            'capture_policy':'before scheduled game day (UTC)'},indent=2))
        print(f'Froze {len(candidates)} player records for game {game_id}')
    # Report snapshot readiness for the current week; never silently claim
    # a post-kickoff capture is eligible for prediction accuracy.
    slate=schedules[(pd.to_numeric(schedules.season,errors='coerce')==SEASON)&(pd.to_numeric(schedules.week,errors='coerce')==meta['week'])&(schedules.game_type.astype(str).str.upper()=='REG')]
    first_day=pd.to_datetime(slate.gameday,errors='coerce',utc=True).min() if not slate.empty else pd.NaT
    snapshot_state={'exists':snapshot.exists(),'accuracy_eligible':False,'captured_at':None,'candidate_count':0,'challenger_features_complete':False}
    if snapshot.exists():
        try:
            frozen=json.loads(snapshot.read_text())
            captured=pd.to_datetime(frozen.get('captured_at'),errors='coerce',utc=True)
            frozen_players=frozen.get('players',[])
            snapshot_state.update({'captured_at':frozen.get('captured_at'),'candidate_count':len(frozen_players),
                'accuracy_eligible':bool(not pd.isna(first_day) and not pd.isna(captured) and captured<first_day),
                'challenger_features_complete':bool(frozen_players and all(p.get('goalLine5') is not None and p.get('recentRz2') is not None for p in frozen_players if p.get('availability')=='ROSTER_ACTIVE'))})
        except (ValueError,TypeError,KeyError) as exc:
            print(f'Invalid frozen snapshot: {exc}',file=sys.stderr)
    snapshot_state['readiness']='ELIGIBLE' if snapshot_state['accuracy_eligible'] and snapshot_state['challenger_features_complete'] else ('BASELINE_ONLY' if snapshot_state['accuracy_eligible'] else 'NOT_ELIGIBLE')
    if snapshot_state['readiness']=='ELIGIBLE':
        print(f"MODEL BATTLE READY: Week {meta['week']} frozen before first game day with experimental features for all roster-active candidates")
    else:
        print(f"MODEL BATTLE NOT READY: Week {meta['week']} status={snapshot_state['readiness']}; capture={snapshot_state['captured_at']}; frozen_candidates={snapshot_state['candidate_count']}",file=sys.stderr)
    snapshot_state['first_game_day_utc']=first_day.isoformat() if not pd.isna(first_day) else None
    snapshot_state['next_action']='WAIT_FOR_NEXT_WEEK' if snapshot.exists() and not snapshot_state['accuracy_eligible'] else ('READY_FOR_GRADING' if snapshot_state['accuracy_eligible'] and snapshot_state['challenger_features_complete'] else ('WAIT_FOR_COMPLETE_FEATURES' if snapshot_state['accuracy_eligible'] else 'AWAIT_PREGAME_CAPTURE'))
    meta['snapshot_diagnostics']=snapshot_state
    # Snapshot capture must precede kickoff of every game being evaluated.
    # A snapshot taken after any kickoff is retained for transparency but not
    # eligible for honest pregame prediction accuracy calculations.
    # Grade previous frozen snapshots against completed PBP. TD scored is measured
    # using the scorer ID, not red-zone opportunities or the candidate's score.
    for prior in sorted(history.glob(f'{SEASON}-week-*.json')):
        try:
            record=json.loads(prior.read_text())
            w=int(record['week'])
            if w>=meta['week']: continue
            game_rows=pbp[(pd.to_numeric(pbp.week,errors='coerce')==w)&(pd.to_numeric(pbp.season,errors='coerce')==SEASON)]
            if game_rows.empty: continue
            needed_td={'rush_touchdown','pass_touchdown','rusher_player_id','receiver_player_id'}
            if not needed_td.issubset(game_rows.columns):
                print(f'Cannot grade week {w}: missing touchdown scorer columns',file=sys.stderr)
                continue
            # Require all scheduled regular-season games in that week to have PBP
            expected=schedules[(pd.to_numeric(schedules.season,errors='coerce')==SEASON)&(pd.to_numeric(schedules.week,errors='coerce')==w)&(schedules.game_type.astype(str).str.upper()=='REG')]
            if expected.empty or not {'game_id','home_score','away_score'}.issubset(expected.columns): continue
            captured=pd.to_datetime(record.get('captured_at'),errors='coerce',utc=True)
            if pd.isna(captured): continue
            if 'gameday' not in expected.columns: continue
            earliest_kickoff=pd.to_datetime(expected.gameday,errors='coerce',utc=True).min()
            # gameday is a date, not kickoff time: conservatively require capture
            # before the first calendar day of games to avoid hindsight leakage.
            pregame_capture=not pd.isna(earliest_kickoff) and captured < earliest_kickoff
            if expected[['home_score','away_score']].isna().any().any(): continue
            if not set(expected.game_id.dropna().astype(str)).issubset(set(game_rows.game_id.dropna().astype(str))): continue
            # Require games to have finished, not merely started.
            if 'gameday' not in expected.columns or pd.to_datetime(expected.gameday,errors='coerce',utc=True).isna().any() or pd.to_datetime(expected.gameday,errors='coerce',utc=True).max() >= pd.Timestamp(now)-pd.Timedelta(days=2):
                continue
            rush=game_rows.loc[pd.to_numeric(game_rows.rush_touchdown,errors='coerce')==1,'rusher_player_id'].dropna().astype(str)
            receiving=game_rows.loc[pd.to_numeric(game_rows.pass_touchdown,errors='coerce')==1,'receiver_player_id'].dropna().astype(str)
            scored=set(rush).union(set(receiving))
            def score_candidate(p):
                def capped(k,den):
                    return min(1,max(0,float(p.get(k,0))/den))
                raw=100*(.35*capped('tdallowed',1.5)+.20*capped('rzallowed',4)+.25*capped('rzshare',50)+.20*capped('playerRz',2.5))
                return int(raw*(.65+.35*min(1,float(p.get('games',0))/6))+.5)
            # Experimental challenger: preserve the original score, and compare only
            # against frozen pregame snapshots with BOTH research fields present.
            # Not a calibrated probability; no hindsight feature recomputation.
            def challenger_score(p):
                baseline=score_candidate(p)
                recent=p.get('recentRz2')
                goal=p.get('goalLine5')
                if recent is None or goal is None: return None
                try:
                    recent=float(recent); goal=float(goal)
                    if not (0<=recent<100 and 0<=goal<100): return None
                except (ValueError,TypeError): return None
                # 80% baseline, 12% recent usage, 8% inside-five usage.
                return round(.80*baseline + 12*min(1,recent/2.5) + 8*min(1,goal/1.0))
            eligible=[p for p in record['players'] if p.get('availability')=='ROSTER_ACTIVE']
            ranked_ids=set()
            for position in ('RB','WR','TE','QB'):
                group=sorted((p for p in eligible if p.get('pos')==position),key=lambda p:(-score_candidate(p),str(p.get('player',''))))
                ranked_ids.update(str(p.get('player_id')) for p in group[:3])
            challenger_eligible=bool(eligible) and all(challenger_score(p) is not None for p in eligible)
            challenger_ids=set()
            if challenger_eligible:
                for position in ('RB','WR','TE','QB'):
                    group=sorted((p for p in eligible if p.get('pos')==position),key=lambda p:(-challenger_score(p),str(p.get('player',''))))
                    challenger_ids.update(str(p.get('player_id')) for p in group[:3])
            graded=[{'player_id':p.get('player_id'),'player':p['player'],'pos':p['pos'],'team':p['team'],'score':score_candidate(p),'top3_position':str(p.get('player_id')) in ranked_ids,'challenger_score':challenger_score(p) if challenger_eligible else None,'challenger_top3_position':str(p.get('player_id')) in challenger_ids if challenger_eligible else None,'scored_td':p.get('player_id') in scored} for p in record['players']]
            (history/f'{SEASON}-week-{w}-results.json').write_text(json.dumps({'season':SEASON,'week':w,'graded_at':meta['generated_at'],'pregame_snapshot':bool(pregame_capture),'snapshot_captured_at':record.get('captured_at'),'accuracy_eligible':bool(pregame_capture),'challenger_eligible':bool(pregame_capture and challenger_eligible),'challenger_policy':'80% original score + 12% recent red-zone chances + 8% inside-five chances; experimental research score, not calibrated probability','graded_count':len(graded),'scored_count':sum(p['scored_td'] for p in graded),'grading_scope':'Rushing and receiving touchdowns only; excludes passing and return TDs','players':graded},indent=2))
        except (ValueError,KeyError,TypeError,AttributeError) as exc:
            print(f'Unable to grade {prior.name}: {exc}',file=sys.stderr)
    # Atomic replacement after full successful validation. Never publish dummy data.
    (OUT/'matchups.json.tmp').write_text(json.dumps(result,ensure_ascii=False,separators=(',',':')))
    (OUT/'status.json.tmp').write_text(json.dumps(meta,indent=2))
    (OUT/'matchups.json.tmp').replace(OUT/'matchups.json')
    (OUT/'status.json.tmp').replace(OUT/'status.json')
    (OUT/'defense_stats_audit.json.tmp').replace(OUT/'defense_stats_audit.json')
    print(f'Published {len(result)} verified records for {SEASON} week {meta["week"]}')

if __name__=='__main__':
    try: main()
    except Exception as exc:
        print(f'FEED UPDATE FAILED (existing published data preserved): {exc}',file=sys.stderr)
        sys.exit(1)

