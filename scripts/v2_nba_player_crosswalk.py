"""Independent NBA.com -> ESPN current-roster identity bridge.

No odds are needed to freeze player evidence. Only an exact, unique full-name
join on the same verified fixture and team is used to relate the two distinct
ID namespaces. Later, the raw Hard Rock name AND explicit nba:<id> must agree.
A lineup hint is identity evidence, not confirmation of participation.
"""
from collections import Counter
from datetime import timedelta
from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo
import re
from scripts.v2_nba_ai_context import exact_name, fresh
from scripts.nba_crossbook_coverage_probe import SPORT, stamp
from scripts.v2_nba_prop_markets import SUPPORTED_PROP_MARKETS
from scripts.v2_market_contracts import aware

LINEUP_MAX_AGE=timedelta(hours=6)  # matches existing NBA role-context window
ROSTER_MAX_AGE=timedelta(hours=24)
FEED_MAX_AGE=timedelta(hours=12)
FALLBACK_MAX_AGE=timedelta(minutes=15)
FALLBACK_WINDOW=timedelta(hours=3)
FALLBACK_SCOREBOARD="https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json"
FALLBACK_BOX="https://cdn.nba.com/static/json/liveData/boxscore/boxscore_{}.json"
DIGITS=re.compile(r"[0-9]+")

def require(ok):
    if not ok: raise ValueError("Player crosswalk source held")

def numeric(x):
    return isinstance(x,str) and DIGITS.fullmatch(x) is not None

def build_crosswalk(feed,rosters,context,game_id,now):
    """Return odds-independent, source-bounded mapping and aggregate coverage.

    Inputs must be authenticated snapshots. No names, player IDs or provider
    data are logged or published by this module.
    """
    require(aware(now) and numeric(game_id))
    fg=fresh(feed.get("generated_at"),now,FEED_MAX_AGE)
    rt=fresh(rosters.get("generated_at"),now,ROSTER_MAX_AGE)
    ct=fresh(context.get("generated_at"),now,LINEUP_MAX_AGE)
    require(fg and rt and ct and isinstance(feed.get("source"),str)
            and feed["source"].startswith("ESPN public NBA")
            and isinstance(rosters.get("source"),str) and rosters["source"].startswith("ESPN team rosters"))
    require(isinstance(feed.get("games"),list))
    matched=[g for g in feed["games"] if str(g.get("id"))==game_id]
    require(len(matched)==1)
    g=matched[0];tip=stamp(g.get("date"));home,away=g.get("home"),g.get("away")
    require(tip and now<tip and g.get("status")=="STATUS_SCHEDULED" and g.get("season_type")==2
            and all(isinstance(t,str) and t for t in (home,away)) and home!=away)
    require(sum(1 for x in feed["games"] if (x.get("home"),x.get("away"),stamp(x.get("date")))==(home,away,tip))==1)
    official=context.get("games",{})
    fallback=context.get("fallback_games",{})
    require(isinstance(official,dict) and isinstance(fallback,dict) and
            all(isinstance(x,dict) for x in (*official.values(),*fallback.values())))
    exact=lambda x:stamp(x.get("tipoff"))==tip and set(x.get("teams",{}))=={home,away}
    # A conflicting official row is not evidence that the game is missing.
    # Never use CDN data to override an official identity or fixture conflict.
    using_fallback=game_id not in official
    if using_fallback:
        require(not any(exact(x) for x in official.values()))
    selected=fallback if using_fallback else official
    cg=selected.get(game_id)
    require(isinstance(cg,dict) and stamp(cg.get("tipoff"))==tip and set(cg.get("teams",{}))=={home,away})
    nba_game_id=cg.get("nba_game_id")
    require(numeric(nba_game_id) and len(nba_game_id)==10 and sum(
            1 for x in selected.values() if x.get("nba_game_id")==nba_game_id)==1 and
            sum(1 for x in selected.values() if exact(x))==1)
    if using_fallback:
        require(not any(x.get("nba_game_id")==nba_game_id for x in official.values()))
        source=context.get("sources",{}).get("lineup_fallback",{})
        age=FALLBACK_MAX_AGE
        require(source.get("status")=="expected" and source.get("url")==FALLBACK_SCOREBOARD and
                cg.get("source")=="NBA_CDN_PREGAME_EXPECTED" and cg.get("source_url")==FALLBACK_BOX.format(nba_game_id) and
                tip-now<=FALLBACK_WINDOW and all(isinstance(t,dict) and t.get("status")=="EXPECTED" and
                    t.get("roster")==[] for t in cg["teams"].values()))
        # Use the original boxscore observation, never the latest refresh attempt.
        lt=fresh(cg.get("observed_at"),now,age)
        identity_source="NBA CDN pregame expected starters + ESPN team roster (exact unique full name and team)"
    else:
        source=context.get("sources",{}).get("lineups",{})
        day=tip.astimezone(ZoneInfo("America/New_York")).strftime("%Y%m%d")
        url=f"https://stats.nba.com/js/data/leaders/00_daily_lineups_{day}.json"
        age=LINEUP_MAX_AGE
        require(source.get("status")=="ok" and source.get("url")==url)
        lt=fresh(source.get("retrieved_at"),now,age)
        identity_source="NBA.com daily lineup + ESPN team roster (exact unique full name and team)"
    ot=fresh(cg.get("observed_at"),now,age)
    require(lt and ot and lt<=ct and ot<=ct and fresh(context.get("generated_at"),now,age))
    expiry=min(fg+FEED_MAX_AGE,rt+ROSTER_MAX_AGE,ct+age,lt+age,ot+age,tip)
    require(now<expiry)
    # Build a full current two-team roster name index, not only candidates.
    by_name={};seen=set()
    for team in (home,away):
        ids=rosters.get("teams",{}).get(team)
        require(isinstance(ids,list) and ids)
        for raw_id in ids:
            mid=str(raw_id);record=rosters.get("players",{}).get(mid)
            require(numeric(mid) and mid not in seen and isinstance(record,dict) and record.get("team")==team)
            seen.add(mid)
            name=exact_name(record.get("name"));require(name)
            by_name.setdefault(name,[]).append((mid,team))
    players=[];rejected=Counter();nba_ids=set();names=set();model_ids=set()
    for team in (home,away):
        t=cg["teams"][team]
        require(t.get("status") in ("EXPECTED","PROJECTED","CONFIRMED") and isinstance(t.get("starters"),list) and len(t["starters"])==5)
        for p in t["starters"]:
            nid=p.get("nba_id");name=exact_name(p.get("name"))
            if using_fallback:
                require(p.get("status")=="Expected" and p.get("availability")=="Active")
            require(numeric(nid) and name and nid not in nba_ids and name not in names)
            nba_ids.add(nid);names.add(name)
            hits=by_name.get(name,[])
            if len(hits)!=1:
                rejected["NAME_NOT_UNIQUE_OR_MISSING"]+=1;continue
            mid,matched_team=hits[0]
            if matched_team!=team or mid in model_ids:
                rejected["TEAM_OR_MODEL_ID_CONFLICT"]+=1;continue
            model_ids.add(mid)
            players.append({"provider_player_id":"nba:"+nid,"model_player_id":mid,"team":team,"name_key":name,
                "source":identity_source,
                "verified_at":now.isoformat(),"valid_until":expiry.isoformat()})
    return {"game_id":game_id,"home_team":home,"away_team":away,"starts_at":g["date"],
            "provider_event_id":None,"nba_game_id":nba_game_id,"players":players}, {
            "expected_starters":10,"identity_matches":len(players),"held":10-len(players),"hold_reasons":dict(rejected)}

def provider_name_key(event,contract):
    """Corroborate NBA namespace + exact full name from the actual target book.

    Contract is already selected by the fresh two-sided exact-line research
    gate. Conflicting player descriptions or duplicate IDs for the same name
    across the target board hold the prop instead of guessing an alias.
    """
    if contract.market not in SUPPORTED_PROP_MARKETS or not re.fullmatch(r"nba:[0-9]+",contract.participant or ""):
        return None
    if event.get("sport_key")!=SPORT or str(event.get("id"))!=contract.event:
        return None
    try:
        books=[b for b in event["bookmakers"] if b.get("key")=="hardrock"]
        if len(books)!=1: return None
        names=set();sides=set();ids_by_name={}
        for m in books[0]["markets"]:
            if m.get("key") not in SUPPORTED_PROP_MARKETS or m.get("period") or m.get("team"): continue
            for o in m["outcomes"]:
                pid=o.get("player_id");name=exact_name(o.get("description"))
                if name and isinstance(pid,str): ids_by_name.setdefault(name,set()).add(pid)
                if pid==contract.participant:
                    names.add(name)
                    if m.get("key")==contract.market and Decimal(str(o.get("point")))==contract.line:
                        sides.add(str(o.get("name","")).lower())
        if len(names)!=1 or None in names or sides!={"over","under"}: return None
        name=next(iter(names))
        return name if ids_by_name.get(name)=={contract.participant} else None
    except (TypeError,KeyError,AttributeError,InvalidOperation):
        return None

