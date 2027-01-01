"""Connect existing independent NBA context to one private odds capture in memory.
No network, no storage, no name-only or numeric-ID namespace assumption.
"""
from datetime import timedelta
from itertools import chain
import re
import unicodedata
from urllib.parse import urlsplit
from scripts.nba_crossbook_capture import normalize
from scripts.nba_crossbook_coverage_probe import SPORT, stamp
from scripts.v2_nba_pair_adapter import normalize_pairs
from scripts.v2_game_pairs import normalize as normalize_game_pairs
from scripts.v2_settlement_scope import GAME_MARKETS
from scripts.v2_nba_prop_markets import CORE_PROP_MARKETS
from scripts.v2_verified_ai import IndependentContext, review_verified_queue

def exact_name(value):
    if not isinstance(value,str) or not value.strip():
        return None
    # No accent stripping, initials, substring or fuzzy alias matching.
    return unicodedata.normalize("NFC"," ".join(value.split())).casefold()

def fresh(value,now,age):
    t=stamp(value)
    return t if t and timedelta(0)<=now-t<=age else None

def require(ok):
    if not ok:
        raise ValueError("Independent NBA context unavailable or ambiguous")

def unique(rows):
    rows=list(rows)
    require(len(rows)==1)
    return rows[0]

def locate_event(board,quote):
    event=unique(e for e in board if e.get("sport_key")==SPORT
                 and str(e.get("id"))==quote.contract.event)
    require(stamp(event.get("commence_time"))==quote.start)
    return event

def identity(event,quote,rosters,game):
    teams=(event.get("home_team"),event.get("away_team"))
    require(all(isinstance(t,str) and t for t in teams) and teams[0]!=teams[1])
    require(set(game["teams"])==set(teams))
    # Obtain provider name only from the identified event, target book,
    # exact market and player; both sides must identify the same person.
    names=set()
    sides=set()
    c=quote.contract
    for book in event["bookmakers"]:
        if book.get("key")!="hardrock": continue
        for market in book["markets"]:
            if market.get("key")!=c.market or market.get("period") or market.get("team"): continue
            for o in market["outcomes"]:
                if o.get("player_id")!=c.participant: continue
                # Conflicting names for the same provider ID, even on another
                # line, invalidate the identity bridge rather than picking one.
                names.add(exact_name(o.get("description")))
                sides.add(str(o.get("name","")).lower())
    require(len(names)==1 and None not in names and {"over","under"}<=sides)
    name=next(iter(names))
    matches=[]
    for team in teams:
        ids=rosters["teams"].get(team)
        require(isinstance(ids,list) and ids and len(ids)==len(set(ids)))
        for pid in ids:
            row=rosters["players"].get(str(pid))
            require(isinstance(row,dict) and row.get("team")==team and exact_name(row.get("name")))
            if exact_name(row["name"])==name:
                matches.append((str(pid),team))
    espn_id,team=unique(matches)
    require(espn_id.isdigit())
    return name,espn_id,team

def _build_evidence(quote,board,captured_at,context,rosters,now,*,prepared):
    """Requires the same raw capture that produced the exact target quote.
    Any invalid/missing evidence stops review; a missed match is not a negative finding.
    """
    require(quote.contract.sport=="NBA" and quote.book=="hardrock")
    require(isinstance(quote.contract.participant,str) and re.fullmatch(r"nba:\d+",quote.contract.participant))
    require(timedelta(0)<=now-captured_at<=timedelta(minutes=5))
    require(quote in prepared)
    event=locate_event(board,quote)
    home,away=event.get("home_team"),event.get("away_team")
    source=context["sources"]["lineups"]
    current=fresh(context.get("generated_at"),now,timedelta(minutes=15))
    injury=context["availability"]
    injury_time=fresh(injury.get("generated_at"),now,timedelta(minutes=15))
    roster_time=fresh(rosters.get("generated_at"),now,timedelta(hours=24))
    require(current and injury_time and roster_time and injury.get("source")=="ESPN" and injury.get("status")=="ok")
    require(isinstance(rosters.get("source"),str) and rosters["source"].startswith("ESPN team rosters"))
    exact=lambda g:stamp(g.get("tipoff"))==quote.start and set(g.get("teams",{}))=={home,away}
    official=[g for g in context["games"].values() if exact(g)]
    if official:
        game=unique(official)
        require(source.get("status")=="ok" and isinstance(source.get("url"),str))
        url=urlsplit(source["url"])
        require(url.scheme=="https" and url.netloc=="stats.nba.com" and not url.query and not url.fragment
                and re.fullmatch(r"/js/data/leaders/00_daily_lineups_\d{8}\.json",url.path))
        lineup_time=fresh(source.get("retrieved_at"),now,timedelta(minutes=15))
    else:
        # The NBA-owned CDN fallback is not confirmation; use only strictly
        # identified, fresh, expected starter hints, never override official data.
        fallback=context.get("sources",{}).get("lineup_fallback",{})
        require(fallback.get("status")=="expected" and fallback.get("url")=="https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json")
        game=unique(g for g in context.get("fallback_games",{}).values() if exact(g))
        require(game.get("source")=="NBA_CDN_PREGAME_EXPECTED" and isinstance(game.get("nba_game_id"),str)
                and re.fullmatch(r"\d{10}",game["nba_game_id"])
                and game.get("source_url")=="https://cdn.nba.com/static/json/liveData/boxscore/boxscore_"+game["nba_game_id"]+".json"
                and all(t.get("status")=="EXPECTED" and not t.get("roster") for t in game["teams"].values()))
        lineup_time=fresh(game.get("observed_at"),now,timedelta(minutes=15))
    observed=fresh(game.get("observed_at"),now,timedelta(minutes=15))
    require(lineup_time and observed and all(t<quote.start for t in (current,lineup_time,injury_time,roster_time,observed)))
    name,espn_id,team=identity(event,quote,rosters,game)
    entries=[]
    for t,info in game["teams"].items():
        require(info.get("status") in ("EXPECTED","PROJECTED","CONFIRMED"))
        starters=info.get("starters")
        roster=info.get("roster")
        require(isinstance(starters,list) and len(starters)==5 and isinstance(roster,list))
        starter_names=[exact_name(p.get("name")) for p in starters]
        require(None not in starter_names and len(set(starter_names))==5)
        for p in chain(starters,roster):
            if exact_name(p.get("name"))==name:
                entries.append((t,p))
    require(all(t==team for t,_ in entries))
    nba_ids={p.get("nba_id") for _,p in entries}
    require(not entries or (len(nba_ids)==1 and all(isinstance(i,str) and i.isdigit() for i in nba_ids)))
    own=game["teams"][team]
    role="UNKNOWN"
    lineup="CONFIRMED" if all(t["status"]=="CONFIRMED" for t in game["teams"].values()) else "UNCERTAIN"
    starter=any(exact_name(p.get("name"))==name for p in own["starters"])
    active=bool(entries) and all(p.get("availability")=="Active" for _,p in entries)
    inactive=any(p.get("availability")=="Inactive" for _,p in entries)
    if starter:
        # Starting status is useful evidence but does not fix minutes or usage.
        role="UNCERTAIN"
    elif entries:
        # A bench listing does not determine playing time.
        role="UNCERTAIN"
    require(isinstance(injury.get("injuries"),list))
    injury_rows=[]
    for row in injury["injuries"]:
        match_id=str(row.get("player_id"))==espn_id
        match_name=exact_name(row.get("player") or row.get("name"))==name
        if match_id or match_name:
            # Missing or mismatched ESPN identity is not a clean bill of health.
            require(match_id and match_name and row.get("team")==team)
            injury_rows.append(row)
    injury_status="UNKNOWN"
    if inactive or any(str(r.get("status","")).upper()!="ACTIVE" for r in injury_rows):
        injury_status="UNCERTAIN"
    elif active and own["status"]=="CONFIRMED" and starter:
        injury_status="CONFIRMED"
    if inactive and starter and own["status"]=="CONFIRMED":
        injury_status=role=lineup="UNCERTAIN"
    if injury_status=="UNCERTAIN" and starter:
        role="UNCERTAIN"
    # Historical tracking, estimated minutes, and expected lineups cannot
    # prove tonight's tactical matchup, so contextual certainty is unknown.
    return IndependentContext(quote.contract,min(current,lineup_time,injury_time,observed),
                              injury_status,role,lineup,"UNKNOWN")

def _build_game_evidence(quote,board,captured_at,context,now,*,prepared):
    """Team-level context only. No player or price identifiers leave the app."""
    require(quote.contract.sport=="NBA" and quote.contract.market in GAME_MARKETS
            and quote.book=="hardrock" and quote in prepared)
    require(timedelta(0)<=now-captured_at<=timedelta(minutes=5) and now<quote.start
            and captured_at+timedelta(minutes=2)<quote.start<=captured_at+timedelta(hours=24))
    event=locate_event(board,quote)
    home,away=event.get("home_team"),event.get("away_team")
    require(all(isinstance(t,str) and t for t in (home,away)) and home!=away)
    current=fresh(context.get("generated_at"),now,timedelta(minutes=15))
    injury=context["availability"]
    injury_time=fresh(injury.get("generated_at"),now,timedelta(minutes=15))
    require(current and injury_time and injury.get("source")=="ESPN" and injury.get("status")=="ok"
            and isinstance(injury.get("injuries"),list))
    exact=lambda g:stamp(g.get("tipoff"))==quote.start and set(g.get("teams",{}))=={home,away}
    official=[g for g in context["games"].values() if exact(g)]
    if official:
        game=unique(official)
        source=context["sources"]["lineups"]
        require(source.get("status")=="ok" and isinstance(source.get("url"),str))
        url=urlsplit(source["url"])
        require(url.scheme=="https" and url.netloc=="stats.nba.com" and not url.query and not url.fragment
                and re.fullmatch(r"/js/data/leaders/00_daily_lineups_\d{8}\.json",url.path))
        lineup_time=fresh(source.get("retrieved_at"),now,timedelta(minutes=15))
    else:
        fallback=context.get("sources",{}).get("lineup_fallback",{})
        require(fallback.get("status")=="expected" and fallback.get("url")=="https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json")
        game=unique(g for g in context.get("fallback_games",{}).values() if exact(g))
        require(game.get("source")=="NBA_CDN_PREGAME_EXPECTED" and isinstance(game.get("nba_game_id"),str)
                and re.fullmatch(r"\d{10}",game["nba_game_id"])
                and game.get("source_url")=="https://cdn.nba.com/static/json/liveData/boxscore/boxscore_"+game["nba_game_id"]+".json"
                and all(t.get("status")=="EXPECTED" and not t.get("roster") for t in game["teams"].values()))
        lineup_time=fresh(game.get("observed_at"),now,timedelta(minutes=15))
    observed=fresh(game.get("observed_at"),now,timedelta(minutes=15))
    require(lineup_time and observed and lineup_time<=observed and all(t<quote.start for t in (current,lineup_time,injury_time,observed)))
    ids=set()
    names=set()
    confirmed=bool(official)
    inactive=False
    for info in game["teams"].values():
        starters=info.get("starters")
        require(info.get("status") in ("EXPECTED","PROJECTED","CONFIRMED")
                and isinstance(starters,list) and len(starters)==5 and isinstance(info.get("roster"),list))
        confirmed=confirmed and info["status"]=="CONFIRMED"
        for p in starters:
            pid=p.get("nba_id")
            name=exact_name(p.get("name"))
            require(isinstance(pid,str) and pid.isdigit() and pid not in ids and name and name not in names)
            ids.add(pid);names.add(name)
            confirmed=confirmed and p.get("status")=="Confirmed" and p.get("availability")=="Active"
            inactive=inactive or p.get("availability")=="Inactive"
    # A clean injury report is not proof every team member is healthy. Do not
    # claim minutes, rotation, tactical certainty or matchup advantage.
    injury_status="UNCERTAIN" if inactive or any(isinstance(r,dict) and r.get("team") in (home,away)
         and str(r.get("status","")).upper()!="ACTIVE" for r in injury["injuries"]) else "UNKNOWN"
    return IndependentContext(quote.contract,min(current,lineup_time,injury_time,observed),
                              injury_status,"UNKNOWN","CONFIRMED" if confirmed else "UNCERTAIN","UNKNOWN")


def build_evidence(quote,board,captured_at,context,rosters,now,*,verified_settlement,prop_markets=CORE_PROP_MARKETS):
    if quote.contract.market in GAME_MARKETS:
        prepared=normalize_game_pairs(board,captured_at,verified_settlement)
        return _build_game_evidence(quote,board,captured_at,context,now,prepared=prepared)
    rows,_=normalize(board,captured_at,"context-only",prop_markets=prop_markets)
    prepared=normalize_pairs(rows,now,verified_settlement,prop_markets=prop_markets)
    return _build_evidence(quote,board,captured_at,context,rosters,now,prepared=prepared)

def review_capture(slate,budget,board,captured_at,context,rosters,reviewer,*,verified_settlement,clock,prop_markets=CORE_PROP_MARKETS):
    """One ranked queue and one budget for props and full-game research."""
    require(slate.get("status")=="RESEARCH_ONLY" and slate.get("plays")==[])
    now=clock()
    quotes={row["contract"]:row["target_quote"] for row in slate["research_candidates"]}
    prepared=[]
    prepared_game=[]
    if any(c.market not in GAME_MARKETS for c in quotes):
        rows,_=normalize(board,captured_at,"context-only",prop_markets=prop_markets)
        prepared=normalize_pairs(rows,now,verified_settlement,prop_markets=prop_markets)
    if any(c.market in GAME_MARKETS for c in quotes):
        prepared_game=normalize_game_pairs(board,captured_at,verified_settlement)
    def evidence_for(contract):
        if contract.market in GAME_MARKETS:
            return _build_game_evidence(quotes[contract],board,captured_at,context,clock(),prepared=prepared_game)
        return _build_evidence(quotes[contract],board,captured_at,context,rosters,clock(),prepared=prepared)
    return review_verified_queue(slate,budget,evidence_for,reviewer,clock=clock)
