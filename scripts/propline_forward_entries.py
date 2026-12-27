"""Capture first eligible, actually observed pregame forecast/quote pair.
Private append-only research: no bets, no provider calls, no raw output.
"""
import argparse
import collections
import datetime as dt
import hashlib
import json
import os
import time
import urllib.parse
from pathlib import Path
from scripts.propline_price_benchmark import (
    SPORT, THRESHOLD, candidate_identity, first_forecasts, matching_events, market_identity,
    number, player_name, team_name
)
from scripts.propline_provider import MARKETS, stamp, valid_price
from scripts.propline_store import PrivateStore, StoreUnavailable, UTC
from scripts.shadow_capture_schedule import EASTERN

AGE=dt.timedelta(minutes=15)
BUFFER=dt.timedelta(seconds=30)
TABLE="prop_shop_odds_forward_entries"
SHADOW_UNSUPPORTED={"anytime_td","first_td"}

def load_forecasts():
    rows=[]
    for name in ("full_scale_candidate_learning.json","nba_candidate_learning.json","nfl_candidate_learning.json"):
        rows.extend(json.loads((Path("data/recommendations")/name).read_text()).get("rows",[]))
    nba=json.loads(Path("data/nba_games.json").read_text())
    return rows,{str(g["id"]):g for g in nba.get("games",[])}


def entry_key(row):
    market,_,side,line=candidate_identity(row)
    data=[row["sport"],str(row["gameId"]),str(row["modelVersion"]),str(row["playerId"]),market,side,float(line)]
    return hashlib.sha256(json.dumps(data,separators=(",",":"),ensure_ascii=False).encode()).hexdigest()


def qualifying(rows,now):
    rows=first_forecasts(rows)
    players=collections.defaultdict(set)
    for row in rows:
        players[row["sport"],str(row["gameId"]),player_name(row["player"])].add(str(row["playerId"]))
    for r in rows:
        start,captured=stamp(r.get("startsAt")),stamp(r.get("capturedAt"))
        if r.get("gameId") and captured<=now<start-BUFFER and r.get("eligible") is True and r.get("reviewRequired") is False and number(r.get("score")) and THRESHOLD[r["sport"]]<=r["score"]<=100 and len(players[r["sport"],str(r["gameId"]),player_name(r["player"])])==1:
            yield r


def live_quote_identity(q,sport):
    return market_identity({"market":q.get("provider_market"),"player":q.get("player_name"),"side":q.get("side"),
                            "line":q.get("line"),"line_type":q.get("line_type")},sport)


def make_entry(row,event,quotes,board_fetched,now):
    identity=candidate_identity(row)
    captured,start,provider_start=map(stamp,(row.get("capturedAt"),row.get("startsAt"),event.get("commence_time")))
    if not identity or not all((captured,start,provider_start,board_fetched)):
        return None,"invalid_time_or_selection"
    tipoff=min(start,provider_start)
    if not captured<=now<tipoff-BUFFER or not now-AGE+BUFFER<=board_fetched<=now:
        return None,"stale_board_or_started"
    matches=[]
    for q in quotes:
        observed=stamp(q.get("observed_at"))
        if (str(q.get("provider_event_id"))!=str(event["provider_event_id"]) or stamp(q.get("commence_time"))!=provider_start
            or q.get("line_type") not in ("main","alternate","milestone") or not valid_price(q.get("american_odds"))
            or not observed or not max(captured,now-AGE+BUFFER)<=observed<=board_fetched
            or live_quote_identity(q,event["sport"])!=identity):
            continue
        matches.append(q)
    if not matches:return None,"no_fresh_exact_quote_after_forecast"
    ranks={"main":0,"alternate":1,"milestone":2}
    rank=min(ranks[q["line_type"]] for q in matches)
    choices=[q for q in matches if ranks[q["line_type"]]==rank]
    if len({q["american_odds"] for q in choices})!=1:return None,"ambiguous_price"
    quote=max(choices,key=lambda q:stamp(q["observed_at"]))
    market,normalized_player,side,line=identity
    opposite=None
    if quote["line_type"] in ("main","alternate"):
        expected=(market,normalized_player,"under" if side=="over" else "over",line)
        opposite_rows=[]
        quote_at=stamp(quote["observed_at"])
        for q in quotes:
            observed=stamp(q.get("observed_at"))
            if (str(q.get("provider_event_id"))==str(event["provider_event_id"]) and stamp(q.get("commence_time"))==provider_start
                and q.get("provider_market")==quote["provider_market"] and q.get("line_type")==quote["line_type"]
                and valid_price(q.get("american_odds")) and observed and max(captured,now-AGE+BUFFER)<=observed<=board_fetched
                and abs(observed-quote_at)<=dt.timedelta(minutes=2)
                and live_quote_identity(q,event["sport"])==expected):
                opposite_rows.append(q)
        if opposite_rows and len({q["american_odds"] for q in opposite_rows})==1:
            opposite=max(opposite_rows,key=lambda q:stamp(q["observed_at"]))
    return {"entry_key":entry_key(row),"sport":row["sport"],"game_id":str(row["gameId"]),"model_version":row["modelVersion"],
            "player_id":str(row["playerId"]),"player_name":row["player"],"market":market,"side":side,"line":line,
            "matchup_score":row["score"],"win_probability":row["probability"],"push_probability":row["pushProbability"],
            "provider_event_id":str(event["provider_event_id"]),"provider_market":quote["provider_market"],"quote_side":quote["side"],
            "quote_line_type":quote["line_type"],"american_odds":quote["american_odds"],"forecast_at":captured.isoformat(),
            "observed_at":stamp(quote["observed_at"]).isoformat(),"board_fetched_at":board_fetched.isoformat(),"tipoff":tipoff.isoformat(),
            "opposite_american_odds":opposite["american_odds"] if opposite else None,
            "opposite_observed_at":stamp(opposite["observed_at"]).isoformat() if opposite else None},"matched"


def read_pages(store,table,params,limit=100):
    for offset in range(0,100000,limit):
        q=urllib.parse.urlencode({**params,"limit":limit,"offset":offset})
        rows=store._request(table+"?"+q)
        if not isinstance(rows,list) or len(rows)>limit:raise StoreUnavailable("Invalid forward evidence page")
        yield from rows
        if len(rows)<limit:return
    raise StoreUnavailable("Forward evidence pagination limit")


def shadow_natural_key(row):
    """Natural shadow identity: same event, market, player and line once."""
    if not str(row.get("model_version") or "").startswith("shadow-mainline-"):
        return None
    line=row.get("line")
    parts=[str(row.get(k) or "").strip() for k in ("sport","provider_event_id","provider_market","player_id")]
    if not number(line) or not all(parts):
        return None
    return (*parts,float(line),str(row["model_version"]))


def current_events(store,now):
    manifests=store._request("prop_shop_odds_board_manifest?select=sport,fetched_at,quote_count,chunk_count")
    if not isinstance(manifests,list):raise StoreUnavailable("Private board metadata unavailable")
    events=[]
    for m in manifests:
        at=stamp(m.get("fetched_at"))
        if not at or not now-AGE+BUFFER<=at<=now or not m.get("quote_count"):continue
        # Only the first chunk per provider ID is needed for fixture metadata.
        params={"select":"provider_event_id,home:markets->0->>home,away:markets->0->>away,commence_time:markets->0->>commence_time",
                "sport":"eq."+m["sport"],"fetched_at":"eq."+m["fetched_at"],"chunk_index":"eq.0","order":"provider_event_id.asc"}
        for event in read_pages(store,"prop_shop_odds_board_chunks",params):
            events.append({**event,"sport":m["sport"],"fetched_at":m["fetched_at"]})
    return events


def read_quotes(store,event):
    chunks=list(read_pages(store,"prop_shop_odds_board_chunks",
        {"select":"chunk_index,quote_count,markets","sport":"eq."+event["sport"],"fetched_at":"eq."+event["fetched_at"],
         "provider_event_id":"eq."+str(event["provider_event_id"]),"order":"chunk_index.asc"},limit=8))
    if not chunks or any(c.get("chunk_index")!=i or not isinstance(c.get("markets"),list) or c.get("quote_count")!=len(c["markets"]) for i,c in enumerate(chunks)):
        return []
    # Reconfirm the active generation after fetching to avoid a partial old
    # read when the publisher swaps manifests and deletes earlier chunks.
    q=urllib.parse.urlencode({"select":"fetched_at","sport":"eq."+event["sport"]})
    manifests=store._request("prop_shop_odds_board_manifest?"+q)
    if not isinstance(manifests,list) or len(manifests)!=1 or stamp(manifests[0]["fetched_at"])!=stamp(event["fetched_at"]):return []
    return [q for c in chunks for q in c["markets"]]


def capture(store,rows,nba_games,now=None):
    # Capture only still-upcoming frozen selections; no re-created forecast.
    clock=(lambda:now) if now is not None else (lambda:dt.datetime.now(UTC))
    now=clock()
    candidates=list(qualifying(rows,now))
    report=collections.Counter(eligible_candidates=len(candidates))
    if not candidates:return dict(report)
    keys={r["entry_key"] for r in read_pages(store,TABLE,{"select":"entry_key","tipoff":"gt."+now.isoformat(),"order":"entry_key.asc"},limit=500)}
    events=current_events(store,now)
    grouped=collections.defaultdict(list);by_event={}
    for r in candidates:
        if entry_key(r) in keys:report["previously_frozen"]+=1;continue
        matches=matching_events(r,events,nba_games)
        if len(matches)!=1:report["no_unique_fixture"]+=1;continue
        e=matches[0];k=e["sport"],str(e["provider_event_id"])
        grouped[k].append(r);by_event[k]=e
    pending=[]
    for key,group in grouped.items():
        event=by_event[key];quotes=read_quotes(store,event)
        # Real clock is checked again before writing, not the start of a slow job.
        t=clock()
        for r in group:
            entry,reason=make_entry(r,event,quotes,stamp(event["fetched_at"]),t)
            report[reason]+=1
            if entry:pending.append(entry)
    for i in range(0,len(pending),100):
        t=clock()
        data=[e for e in pending[i:i+100] if stamp(e["tipoff"])>t+BUFFER and stamp(e["observed_at"])>=t-AGE+BUFFER]
        report["expired_before_write"]+=len(pending[i:i+100])-len(data)
        if not data:continue
        for e in data:
            if e["opposite_observed_at"] and stamp(e["opposite_observed_at"])<t-AGE+BUFFER:
                e["opposite_american_odds"]=e["opposite_observed_at"]=None
        inserted=store._request(TABLE+"?on_conflict=entry_key&select=entry_key",data,ignore_duplicates=True)
        if not isinstance(inserted,list) or not {x.get("entry_key") for x in inserted}<={x["entry_key"] for x in data}:
            raise StoreUnavailable("Invalid forward evidence receipt")
        report["recorded"]+=len(inserted)
        report["already_recorded_concurrently"]+=len(data)-len(inserted)
    return dict(report)


def shadow_supported_market(row):
    sport=row.get("sport")
    if sport not in SPORT:
        return False
    market=row.get("market")
    return market in set(MARKETS[SPORT[sport]].values())-SHADOW_UNSUPPORTED


def capture_shadow_mainline(store,rows,nba_games,now=None,dry_run=False,max_entries=None):
    """Shadow-only main-line capture. No change to the live forecast path.

    It selects only frozen forecasts whose exact line matches a two-sided main
    quote in the same board snapshot. Alternate or milestone quotes are skipped,
    never reused for a main line. It writes only new rows to the existing table.
    """
    clock=(lambda:now) if now is not None else (lambda:dt.datetime.now(UTC))
    now=clock()
    candidates=[r for r in qualifying(rows,now) if shadow_supported_market(r)]
    report=collections.Counter(eligible_candidates=len(candidates))
    if not candidates:
        return dict(report)
    existing=list(read_pages(store,TABLE,{"select":"entry_key,provider_event_id,provider_market,player_id,line,model_version,sport","tipoff":"gt."+now.isoformat(),"order":"entry_key.asc"},limit=500))
    keys={r["entry_key"] for r in existing}
    identities={shadow_natural_key(r) for r in existing}
    events=current_events(store,now)
    grouped=collections.defaultdict(list);by_event={}
    for r in candidates:
        k=entry_key(r)
        if k in keys:
            report["previously_frozen"]+=1
            continue
        matches=matching_events(r,events,nba_games)
        if len(matches)!=1:
            report["no_unique_fixture"]+=1
            continue
        e=matches[0];key=e["sport"],str(e["provider_event_id"])
        grouped[key].append(r);by_event[key]=e
    pending=[]
    seen_identities=set()
    for key,group in grouped.items():
        event=by_event[key];quotes=read_quotes(store,event)
        t=clock()
        for r in group:
            entry,reason=make_entry(r,event,quotes,stamp(event["fetched_at"]),t)
            if not entry:
                report[reason]+=1
                continue
            if entry.get("quote_line_type")!="main":
                report["not_main_line"]+=1
                continue
            if not entry.get("opposite_american_odds") or not entry.get("opposite_observed_at"):
                report["missing_main_opposite"]+=1
                continue
            identity=shadow_natural_key(entry)
            if identity and (identity in identities or identity in seen_identities):
                report["previously_frozen_shadow_identity"]+=1
                continue
            if identity:
                seen_identities.add(identity)
            report["matched_mainline_two_sided"]+=1
            pending.append(entry)
    if max_entries is not None and max_entries>=0 and len(pending)>max_entries:
        report["dropped_over_max_entries"]=len(pending)-max_entries
        pending=pending[:max_entries]
    if dry_run:
        t=clock()
        fresh=[e for e in pending if stamp(e["tipoff"])>t+BUFFER and stamp(e["observed_at"])>=t-AGE+BUFFER and stamp(e["opposite_observed_at"])>=t-AGE+BUFFER]
        report["expired_before_write"]+=len(pending)-len(fresh)
        report["would_record"]+=len(fresh)
        report["would_record_two_sided"]+=sum(bool(e.get("opposite_american_odds")) for e in fresh)
        report["would_record_mainline"]+=sum(e.get("quote_line_type")=="main" for e in fresh)
        return dict(report)
    for i in range(0,len(pending),100):
        t=clock()
        data=[e for e in pending[i:i+100] if stamp(e["tipoff"])>t+BUFFER and stamp(e["observed_at"])>=t-AGE+BUFFER and stamp(e["opposite_observed_at"])>=t-AGE+BUFFER]
        report["expired_before_write"]+=len(pending[i:i+100])-len(data)
        if not data:
            continue
        inserted=store._request(TABLE+"?on_conflict=entry_key&select=entry_key",data,ignore_duplicates=True)
        if not isinstance(inserted,list) or not {x.get("entry_key") for x in inserted}<={x["entry_key"] for x in data}:
            raise StoreUnavailable("Invalid forward evidence receipt")
        report["recorded"]+=len(inserted)
        report["recorded_mainline"]+=sum(e.get("quote_line_type")=="main" for e in data)
        report["recorded_two_sided"]+=sum(bool(e.get("opposite_american_odds")) for e in data)
        report["already_recorded_concurrently"]+=len(data)-len(inserted)
    return dict(report)


BOARD_SPORT={"basketball_nba":"NBA","football_nfl":"NFL"}


def load_shadow_games():
    data=json.loads(Path("data/game_picks.json").read_text())
    return {str(g["game_id"]):g for g in data.get("games",[]) if g.get("game_id")}


def shadow_fixture(event,nba_games,nfl_games):
    sport=BOARD_SPORT.get(event.get("sport"))
    start=stamp(event.get("commence_time"));home=team_name(event.get("home"));away=team_name(event.get("away"))
    if not sport or not start or not home or not away or home==away:
        return []
    if sport=="NBA":
        games=nba_games.values();date_key="date";id_key="id"
    else:
        games=nfl_games.values();date_key="kickoff_at";id_key="game_id"
    matches=[]
    for g in games:
        at=stamp(g.get(date_key))
        if (at and abs((at-start).total_seconds())<=1800 and team_name(g.get("home"))==home and team_name(g.get("away"))==away):
            matches.append((sport,str(g.get(id_key))))
    return matches


def shadow_mainline_targets(store,nba_games,now=None,sports=None):
    """Read current two-sided main lines for supported standard player props.

    Output contains identities and lines only, never prices. Markets without a
    single fresh two-sided main line are skipped. Only future Eastern-date games
    and the requested sports are eligible.
    """
    now=now or dt.datetime.now(UTC)
    allowed=None
    if sports:
        allowed={str(s).strip().upper() for s in sports if str(s).strip()}
        if allowed-{"NBA","NFL"}:
            raise SystemExit("Unsupported sports: "+",".join(sorted(allowed-{"NBA","NFL"})))
    today_eastern=now.astimezone(EASTERN).date()
    nfl_games=load_shadow_games()
    events=current_events(store,now)
    counts=collections.Counter(board_events=len(events))
    targets=[]
    for event in events:
        sport=BOARD_SPORT.get(event.get("sport"))
        if not sport:
            counts["unsupported_sport"]+=1
            continue
        if allowed is not None and sport not in allowed:
            counts["sport_not_scheduled"]+=1
            continue
        start=stamp(event.get("commence_time"))
        if not start or start<=now+BUFFER:
            counts["event_started_or_missing_start"]+=1
            continue
        eastern_start=start.astimezone(EASTERN)
        if eastern_start.date()<today_eastern:
            counts["eastern_game_date_past"]+=1
            continue
        matches=shadow_fixture(event,nba_games,nfl_games)
        if len(matches)!=1:
            counts["fixture_unmatched" if not matches else "fixture_ambiguous"]+=1
            continue
        game_id=matches[0][1]
        quotes=read_quotes(store,event)
        if not quotes:
            counts["event_without_quotes"]+=1
            continue
        board_fetched=stamp(event.get("fetched_at"))
        supported=set(MARKETS[SPORT[sport]].values())-SHADOW_UNSUPPORTED
        groups=collections.defaultdict(dict)
        for q in quotes:
            if q.get("line_type")!="main" or not valid_price(q.get("american_odds")):
                continue
            market=q.get("market") or MARKETS[SPORT[sport]].get(q.get("provider_market"))
            if market not in supported:
                continue
            observed=stamp(q.get("observed_at"))
            if not observed or not now-AGE+BUFFER<=observed<=board_fetched:
                continue
            side=str(q.get("side") or "").lower()
            if side not in ("over","under"):
                continue
            line=q.get("line")
            if not number(line) or line<=0:
                continue
            key=(q.get("provider_market") or market,player_name(q.get("player_name")),float(line))
            groups[key][side]=q
        by_market=collections.defaultdict(list)
        for (provider_market,normalized_player,line),sides in groups.items():
            if set(sides)!={"over","under"}:
                counts["main_line_missing_opposite"]+=1
                continue
            if abs(stamp(sides["over"]["observed_at"])-stamp(sides["under"]["observed_at"]))>dt.timedelta(minutes=2):
                counts["main_line_pair_too_wide"]+=1
                continue
            by_market[(provider_market,normalized_player)].append((line,sides))
        for (provider_market,normalized_player),pairs in by_market.items():
            if len(pairs)!=1:
                counts["ambiguous_main_line"]+=1
                continue
            line,sides=pairs[0]
            q=sides["over"]
            market=q.get("market") or MARKETS[SPORT[sport]].get(provider_market)
            targets.append({"sport":sport,"gameId":game_id,"provider_event_id":str(event["provider_event_id"]),
                "home":event.get("home"),"away":event.get("away"),"commence_time":event.get("commence_time"),
                "easternDate":eastern_start.date().isoformat(),"easternStart":eastern_start.isoformat(),
                "playerName":q.get("player_name"),"market":market,"line":line})
            counts["main_line_targets"]+=1
    return targets,dict(counts)


def capture_shadow_generated(store,forecasts,nba_games,now=None,dry_run=False,max_entries=None,wait_seconds=0,poll_seconds=15,sleep=time.sleep):
    """Capture new two-sided main-line shadow entries from generated forecasts.

    A quote must be observed after the generated forecast and both sides must be
    on the same fresh board snapshot. No alternate or milestone quote is accepted
    for a main line. Existing rows and the live forecast path are untouched.
    """
    clock=(lambda:now) if now is not None else (lambda:dt.datetime.now(UTC))
    start=clock()
    forecasts=[r for r in forecasts or [] if str(r.get("modelVersion") or "").startswith("shadow-mainline-") and shadow_supported_market(r)]
    report=collections.Counter(generated_forecasts=len(forecasts))
    candidates=list(qualifying(forecasts,start))
    report["eligible_generated_forecasts"]=len(candidates)
    if not candidates:
        return dict(report)
    existing=list(read_pages(store,TABLE,{"select":"entry_key,provider_event_id,provider_market,player_id,line,model_version,sport","tipoff":"gt."+start.isoformat(),"order":"entry_key.asc"},limit=500))
    keys={r["entry_key"] for r in existing}
    identities={shadow_natural_key(r) for r in existing}
    fresh_candidates=[]
    for r in candidates:
        if entry_key(r) in keys:
            report["previously_frozen"]+=1
        else:
            fresh_candidates.append(r)
    if not fresh_candidates:
        return dict(report)
    deadline=start+dt.timedelta(seconds=max(0,wait_seconds))
    last_counts=None
    pending=[]
    while True:
        t=clock()
        poll=collections.Counter()
        events=current_events(store,t)
        grouped=collections.defaultdict(list);by_event={}
        for r in fresh_candidates:
            matches=matching_events(r,events,nba_games)
            if len(matches)!=1:
                poll["no_unique_fixture"]+=1
                continue
            e=matches[0];key=e["sport"],str(e["provider_event_id"])
            grouped[key].append(r);by_event[key]=e
        pending=[]
        seen_identities=set()
        for key,group in grouped.items():
            event=by_event[key];quotes=read_quotes(store,event)
            tt=clock()
            for r in group:
                entry,reason=make_entry(r,event,quotes,stamp(event["fetched_at"]),tt)
                if not entry:
                    poll[reason]+=1
                    continue
                if entry.get("quote_line_type")!="main":
                    poll["not_main_line"]+=1
                    continue
                if not entry.get("opposite_american_odds") or not entry.get("opposite_observed_at"):
                    poll["missing_main_opposite"]+=1
                    continue
                identity=shadow_natural_key(entry)
                if identity and (identity in identities or identity in seen_identities):
                    poll["previously_frozen_shadow_identity"]+=1
                    continue
                if identity:
                    seen_identities.add(identity)
                poll["matched_mainline_two_sided"]+=1
                pending.append(entry)
        last_counts=poll
        if pending or clock()>=deadline:
            break
        sleep(max(0,poll_seconds))
    report.update(last_counts or {})
    if now is None and wait_seconds and not pending and clock()>=deadline:
        report["wait_timeout"]=1
    if max_entries is not None and max_entries>=0 and len(pending)>max_entries:
        report["dropped_over_max_entries"]=len(pending)-max_entries
        pending=pending[:max_entries]
    if dry_run:
        t=clock()
        fresh=[e for e in pending if stamp(e["tipoff"])>t+BUFFER and stamp(e["observed_at"])>=t-AGE+BUFFER and stamp(e["opposite_observed_at"])>=t-AGE+BUFFER]
        report["expired_before_write"]+=len(pending)-len(fresh)
        report["would_record"]+=len(fresh)
        report["would_record_mainline"]+=sum(e.get("quote_line_type")=="main" for e in fresh)
        report["would_record_two_sided"]+=sum(bool(e.get("opposite_american_odds")) for e in fresh)
        return dict(report)
    for i in range(0,len(pending),100):
        t=clock()
        data=[e for e in pending[i:i+100] if stamp(e["tipoff"])>t+BUFFER and stamp(e["observed_at"])>=t-AGE+BUFFER and stamp(e["opposite_observed_at"])>=t-AGE+BUFFER]
        report["expired_before_write"]+=len(pending[i:i+100])-len(data)
        if not data:
            continue
        inserted=store._request(TABLE+"?on_conflict=entry_key&select=entry_key",data,ignore_duplicates=True)
        if not isinstance(inserted,list) or not {x.get("entry_key") for x in inserted}<={x["entry_key"] for x in data}:
            raise StoreUnavailable("Invalid forward evidence receipt")
        report["recorded"]+=len(inserted)
        report["recorded_mainline"]+=sum(e.get("quote_line_type")=="main" for e in data)
        report["recorded_two_sided"]+=sum(bool(e.get("opposite_american_odds")) for e in data)
        report["already_recorded_concurrently"]+=len(data)-len(inserted)
    return dict(report)


def main(argv=None):
    parser=argparse.ArgumentParser(description="Private forward evidence capture")
    parser.add_argument("--shadow-mainline",action="store_true",help="Run the shadow-only main-line two-sided path")
    parser.add_argument("--dry-run",action="store_true",help="Report shadow main-line matches without writing")
    parser.add_argument("--max-entries",type=int,default=0,help="Optional cap for this shadow capture run")
    parser.add_argument("--shadow-mainline-targets",default="",help="Write shadow main-line target identities without prices")
    parser.add_argument("--shadow-mainline-capture",default="",help="Capture generated shadow forecasts JSON after a fresh snapshot")
    parser.add_argument("--wait-seconds",type=int,default=0,help="Wait for a fresh board snapshot after generated forecasts")
    parser.add_argument("--poll-seconds",type=int,default=15,help="Polling interval while waiting for a fresh snapshot")
    parser.add_argument("--sports",default="",help="Comma-separated sports filter for shadow targets (NBA,NFL)")
    args=parser.parse_args(argv)
    store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
    rows,nba_games=load_forecasts()
    if args.shadow_mainline_targets:
        sports=[s.strip().upper() for s in args.sports.split(",") if s.strip()]
        targets,counts=shadow_mainline_targets(store,nba_games,sports=sports or None)
        captured_at=dt.datetime.now(UTC).isoformat()
        Path(args.shadow_mainline_targets).write_text(json.dumps({"capturedAt":captured_at,"targets":targets},separators=(",",":")))
        print("SHADOW_TARGETS_SUMMARY:",json.dumps({"status":"SHADOW_TARGETS_ONLY","capturedAt":captured_at,"targets":len(targets),"counts":counts},separators=(",",":")))
        return
    if args.shadow_mainline_capture:
        data=json.loads(Path(args.shadow_mainline_capture).read_text())
        counts=capture_shadow_generated(store,data.get("rows",[]),nba_games,dry_run=args.dry_run,max_entries=args.max_entries or None,wait_seconds=args.wait_seconds,poll_seconds=args.poll_seconds)
        status="SHADOW_MAINLINE_DRY_RUN" if args.dry_run else "SHADOW_MAINLINE_CAPTURE"
        print("SHADOW_MAINLINE_SUMMARY:",json.dumps({"status":status,"provider_requests":0,"counts":counts},separators=(",",":")))
        return
    if args.shadow_mainline:
        counts=capture_shadow_mainline(store,rows,nba_games,dry_run=args.dry_run,max_entries=args.max_entries or None)
        status="SHADOW_MAINLINE_DRY_RUN" if args.dry_run else "SHADOW_MAINLINE_CAPTURE"
        print("SHADOW_MAINLINE_SUMMARY:",json.dumps({"status":status,"provider_requests":0,"counts":counts},separators=(",",":")))
        return
    print("PRIVATE_FORWARD_QUOTE_SUMMARY:",json.dumps({"status":"RESEARCH_ONLY","provider_requests":0,"counts":capture(store,rows,nba_games)},separators=(",",":")))


if __name__=="__main__":
    try:main()
    except StoreUnavailable as exc:raise SystemExit(str(exc)) from None

