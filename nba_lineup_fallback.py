"""Bounded NBA-owned live-data fallback; pregame starters are EXPECTED only."""
import datetime as dt
import re
from collections import Counter

SCOREBOARD="https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json"
BOX="https://cdn.nba.com/static/json/liveData/boxscore/boxscore_{}.json"
CODES={'ATL':'Atlanta Hawks','BOS':'Boston Celtics','BKN':'Brooklyn Nets','CHA':'Charlotte Hornets','CHI':'Chicago Bulls','CLE':'Cleveland Cavaliers','DAL':'Dallas Mavericks','DEN':'Denver Nuggets','DET':'Detroit Pistons','GSW':'Golden State Warriors','HOU':'Houston Rockets','IND':'Indiana Pacers','LAC':'LA Clippers','LAL':'Los Angeles Lakers','MEM':'Memphis Grizzlies','MIA':'Miami Heat','MIL':'Milwaukee Bucks','MIN':'Minnesota Timberwolves','NOP':'New Orleans Pelicans','NYK':'New York Knicks','OKC':'Oklahoma City Thunder','ORL':'Orlando Magic','PHI':'Philadelphia 76ers','PHX':'Phoenix Suns','POR':'Portland Trail Blazers','SAC':'Sacramento Kings','SAS':'San Antonio Spurs','TOR':'Toronto Raptors','UTA':'Utah Jazz','WAS':'Washington Wizards'}

def stamp(x):
    try:
        t=dt.datetime.fromisoformat(x.replace('Z','+00:00'))
        return t if t.utcoffset() is not None else None
    except (AttributeError,ValueError,TypeError):return None

def fixture(g):
    if not isinstance(g,dict) or not isinstance(g.get('homeTeam'),dict) or not isinstance(g.get('awayTeam'),dict):return None,None,None
    return (CODES.get(g['homeTeam'].get('teamTricode')),
            CODES.get(g['awayTeam'].get('teamTricode')),stamp(g.get('gameTimeUTC')))

def expected(team):
    players=team.get('players')
    if not isinstance(players,list):return None
    starters=[]
    for p in players:
        if str(p.get('starter'))!='1':continue
        pid=str(p.get('personId',''));name=p.get('name')
        if not pid.isdigit() or not isinstance(name,str) or not name.strip() or p.get('status')!='ACTIVE':return None
        starters.append({'nba_id':pid,'name':name,'position':'','status':'Expected','availability':'Active'})
    if len(starters)!=5 or len({p['nba_id'] for p in starters})!=5 or len({p['name'].casefold() for p in starters})!=5:return None
    return {'status':'EXPECTED','starters':starters,'roster':[]}

def recover(upcoming,official,old,now,day,loader):
    """At most one scoreboard + three boxscores per ten-minute interval.
    Cache only same-game dated evidence, never renew its observation on failure.
    """
    old_source=old.get('sources',{}).get('lineup_fallback',{})
    last=stamp(old_source.get('last_attempt_at'))
    eligible={str(g['id']):g for g in upcoming if str(g['id']) not in official and
              (t:=stamp(g.get('date'))) and now<t<=now+dt.timedelta(hours=3)}
    retained={}
    for gid,g in old.get('fallback_games',{}).items():
        t=stamp(g.get('observed_at'))
        if (gid in eligible and g.get('tipoff')==eligible[gid]['date'] and
            set(g.get('teams',{}))=={eligible[gid]['home'],eligible[gid]['away']} and
            t and dt.timedelta(0)<=now-t<=dt.timedelta(minutes=15) and
            g.get('source')=='NBA_CDN_PREGAME_EXPECTED' and
            all(v.get('status')=='EXPECTED' for v in g.get('teams',{}).values())):
            retained[gid]=g
    source={'status':'expected' if retained else 'unavailable','url':SCOREBOARD,
            'last_attempt_at':old_source.get('last_attempt_at'),'requests':0,'reason':'NO_NEARBY_MISSING_GAMES'}
    if not eligible:return {},source
    if last and dt.timedelta(0)<=now-last<dt.timedelta(minutes=10):
        source['reason']='COOLDOWN'
        return retained,source
    source['last_attempt_at']=now.isoformat();source['reason']='NO_VERIFIED_EXPECTED_STARTERS'
    try:
        source['requests']+=1;board=loader(SCOREBOARD)['scoreboard']
        if board.get('gameDate')!=str(day) or not isinstance(board.get('games'),list):
            source['reason']='SCOREBOARD_DATE_OR_SCHEMA_MISMATCH';return retained,source
    except Exception:
        source['reason']='SCOREBOARD_UNAVAILABLE';return retained,source
    candidates=[]
    for gid,g in eligible.items():
        matches=[row for row in board['games'] if fixture(row)==(g['home'],g['away'],stamp(g['date'])) and row.get('gameStatus')==1]
        if len(matches)==1:
            bid=str(matches[0].get('gameId',''))
            if re.fullmatch(r'\d{10}',bid):candidates.append((gid,g,bid))
    counts=Counter(bid for _,_,bid in candidates)
    # Prefer near tipoffs; do not spend fallback calls on already fresh data.
    for gid,g,bid in sorted(candidates,key=lambda x:stamp(x[1]['date'])):
        if gid in retained or counts[bid]!=1:continue
        if source['requests']>=4:break
        try:
            source['requests']+=1;url=BOX.format(bid);box=loader(url)['game']
            if str(box.get('gameId'))!=bid or box.get('gameStatus')!=1 or fixture(box)!=(g['home'],g['away'],stamp(g['date'])):continue
            home,away=expected(box['homeTeam']),expected(box['awayTeam'])
            if not home or not away:continue
            if {p['nba_id'] for p in home['starters']}&{p['nba_id'] for p in away['starters']}:continue
            retained[gid]={'nba_game_id':bid,'tipoff':g['date'],'observed_at':now.isoformat(),
                           'source':'NBA_CDN_PREGAME_EXPECTED','source_url':url,
                           'teams':{g['home']:home,g['away']:away}}
        except Exception:continue
    if retained:source.update(status='expected',reason='EXPECTED_ONLY')
    return retained,source
