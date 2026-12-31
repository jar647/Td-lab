"""Private historical closing/settlement capture for walk-forward research.
Never reconstructs a pregame model forecast from a result or closing quote.
"""
import argparse
import datetime as dt
import gzip
import io
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from scripts.propline_provider import MARKETS, GAME_MARKETS, ProviderUnavailable, stamp, valid_price, quota_headers, reserve_reached
from scripts.propline_store import PrivateStore, StoreUnavailable, UTC
from scripts.propline_price_benchmark import SPORT, THRESHOLD, first_forecasts, fixture, number, team_name


class HistoryAPI:
    def __init__(self, key, call_cap, opener=None, renew=None, retries=2, backoff=(1, 2), sleep=time.sleep):
        if not key:
            raise ProviderUnavailable("Missing PROPLINE_API_KEY")
        if not isinstance(retries, int) or retries < 0:
            raise ProviderUnavailable("Invalid history retry setting")
        self.key, self.call_cap, self.calls = key, call_cap, 0
        self.quota = {}
        self.renew = renew
        self.opener = opener or urllib.request.urlopen
        self.retries = retries
        self.backoff = tuple(backoff or ())
        self.sleep = sleep

    def get(self, path, **params):
        url = "https://api.prop-line.com/v1" + path + "?" + urllib.parse.urlencode(params)
        attempts = self.retries + 1
        for attempt in range(attempts):
            if self.calls >= self.call_cap or reserve_reached(self.quota, dt.datetime.now(UTC)):
                raise ProviderUnavailable("Historical request budget reached")
            if self.renew:
                self.renew()
            self.calls += 1
            req = urllib.request.Request(url, headers={"X-API-Key":self.key,"Accept-Encoding":"gzip"})
            try:
                with self.opener(req, timeout=45) as res:
                    self.quota = quota_headers(res.headers)
                    raw = res.read(30_000_001)
                    if len(raw)>30_000_000: raise ProviderUnavailable("History response too large")
                    if res.headers.get("Content-Encoding","").lower()=="gzip":
                        with gzip.GzipFile(fileobj=io.BytesIO(raw)) as stream: raw=stream.read(80_000_001)
                    if len(raw)>80_000_000: raise ProviderUnavailable("History response too large")
                    return json.loads(raw)
            except urllib.error.HTTPError as exc:
                headers = quota_headers(exc.headers or {})
                if headers: self.quota = headers
                error = ProviderUnavailable("History provider HTTP "+str(exc.code))
                if exc.code < 500 or attempt + 1 >= attempts:
                    raise error from None
            except (OSError, ValueError, EOFError, TimeoutError):
                error = ProviderUnavailable("History provider unavailable")
                if attempt + 1 >= attempts:
                    raise error from None
            if self.sleep:
                delay = self.backoff[min(attempt, len(self.backoff) - 1)] if self.backoff else 0
                if delay: self.sleep(delay)
        raise ProviderUnavailable("History provider unavailable")


def outcomes(data):
    if not isinstance(data, dict):
        raise ProviderUnavailable("Malformed event history")
    for b in data.get("bookmakers", []):
        if b.get("key")!="hardrock": continue
        for m in b.get("markets", []):
            if m.get("period") or m.get("team"): continue
            for o in m.get("outcomes", []):
                yield m,o


def closing_rows(sport,data,kickoff):
    rows=[]
    for m,o in outcomes(data):
        if m.get("key") not in (*GAME_MARKETS,*MARKETS[sport]): continue
        closed=stamp(o.get("closing_at"))
        if not closed or closed>kickoff or not valid_price(o.get("price")): continue
        opened=stamp(o.get("opening_at"))
        # Opening prices are stored only when their documented timestamp
        # precedes kickoff. Closing quotes are not evidence of earlier offers.
        opening_ok=opened and opened<=closed and valid_price(o.get("opening_price"))
        last_seen=stamp(o.get("closing_last_seen_at"))
        rows.append({"market":m["key"],"player":o.get("description"),"side":o.get("name"),
          "line":o.get("point"),"line_type":o.get("line_type") or m.get("line_type"),
          "price":o["price"],"closing_at":closed.isoformat(),
          "closing_last_seen_at":last_seen.isoformat() if last_seen and last_seen<=kickoff else None,
          "is_stale":o.get("is_stale"),"opening_price":o.get("opening_price") if opening_ok else None,
          "opening_line":o.get("opening_point") if opening_ok else None,
          "opening_at":opened.isoformat() if opening_ok else None})
    return rows


def grade_rows(sport,data,kickoff,expected_event=None):
    if not isinstance(data,dict): raise ProviderUnavailable("Malformed event history")
    if data.get("status")!="final": return []
    rows=[]
    all_results=list(outcomes(data))
    # Only a complete, explicitly identified NBA event response may be reused
    # for cross-book grading. Preserve legacy grading data without claiming
    # provider identity when a response lacks any required evidence.
    scoped=[(m,o) for m,o in all_results if m.get("key") in ("player_points","player_rebounds","player_assists")]
    exact_identity=(sport=="basketball_nba" and expected_event is not None
        and str(data.get("id"))==str(expected_event) and data.get("sport_key")==sport
        and (data.get("commence_time") is None or stamp(data.get("commence_time"))==kickoff)
        and bool(scoped) and all(isinstance(o.get("player_id"),str) and re.fullmatch(r"nba:\d+",o["player_id"])
            and o.get("resolution") in ("won","lost","push","void")
            and stamp(o.get("resolved_at")) and stamp(o["resolved_at"])>=kickoff for _,o in scoped))
    for m,o in all_results:
        if m.get("key") not in MARKETS[sport] or o.get("resolution") not in ("won","lost","push","void"): continue
        resolved=stamp(o.get("resolved_at"))
        if not resolved or resolved<kickoff: continue
        row={"market":m["key"],"player":o.get("description"),"side":o.get("name"),"line":o.get("point"),
                     "line_type":o.get("line_type") or m.get("line_type"),
                     "grade":o["resolution"],"actual":o.get("actual_value"),"resolved_at":resolved.isoformat()}
        if exact_identity and m["key"] in ("player_points","player_rebounds","player_assists"):
            row.update(provider_player_id=o["player_id"],identity_source="provider_event_player_v1")
        rows.append(row)
    return rows


def build_targets(ledger, prop_rows, nba_games, interactive=()):
    """Rank by immutable forecast coverage, never by a game's result or payout."""
    targets={}
    def add(sport, home, away, start, captured, kind):
        start,captured=stamp(start),stamp(captured)
        home,away=team_name(home),team_name(away)
        if sport not in SPORT or not start or not captured or captured>=start or not home or not away or home==away:
            return
        key=(SPORT[sport],home,away,start)
        targets.setdefault(key,set()).add(kind)
    for row in ledger.get("records",[]):
        if row.get("draws")!=100000 or row.get("mode") not in ("ui-strength","ui-fallback","ui-unanchored","matchup","matchup-lineup","candidate-shadow"):
            continue
        if (row.get("forecast") or {}).get("basis")!="simulated-score-v1":
            continue
        add(row.get("sport"),row.get("home_team"),row.get("away_team"),row.get("starts_at"),row.get("captured_at"),"game")
    for row in interactive:
        if row.get("source")=="interactive" and row.get("draws")==100000:
            add(row.get("sport"),row.get("home"),row.get("away"),row.get("tipoff"),row.get("captured_at"),"game")
    for row in first_forecasts(prop_rows):
        if row.get("eligible") is not True or row.get("reviewRequired") is not False or not number(row.get("score")) or row["score"]<THRESHOLD[row["sport"]]:
            continue
        teams=fixture(row,nba_games)
        if teams:
            add(row["sport"],*teams,row.get("startsAt"),row.get("capturedAt"),"prop")
    return targets


def read_targets(store):
    ledger=json.loads(Path("data/game_simulator_learning.json").read_text())
    nba=json.loads(Path("data/nba_games.json").read_text())
    games={str(g["id"]):g for g in nba.get("games",[])}
    prop_rows=[]
    for name in ("full_scale_candidate_learning.json","nba_candidate_learning.json","nfl_candidate_learning.json"):
        prop_rows.extend(json.loads((Path("data/recommendations")/name).read_text()).get("rows",[]))
    interactive=[]
    for offset in range(0,100000,100):
        query=urllib.parse.urlencode({"select":"sport,tipoff,captured_at,draws,source,home:input_snapshot->>home,away:input_snapshot->>away","order":"id.asc","limit":100,"offset":offset})
        batch=store._request("game_simulator_forecasts?"+query)
        if not isinstance(batch,list) or len(batch)>100:
            raise StoreUnavailable("Invalid simulator forecast metadata")
        interactive.extend(batch)
        if len(batch)<100:break
    else:
        raise StoreUnavailable("Simulator forecast metadata limit reached")
    return build_targets(ledger,prop_rows,games,interactive)


def read_forward_ids(store):
    """Provider event IDs referenced by existing frozen forward entries.

    These are already-saved forecasts waiting for settlement history. Returning
    their event IDs lets the existing historical capture slots recover missing
    grades without adding provider requests or touching live capture.
    """
    out={}
    for offset in range(0,100000,500):
        query=urllib.parse.urlencode({"select":"sport,provider_event_id","order":"entry_key.asc","limit":500,"offset":offset})
        batch=store._request("prop_shop_odds_forward_entries?"+query)
        if not isinstance(batch,list) or len(batch)>500:
            raise StoreUnavailable("Invalid forward entry metadata")
        for row in batch:
            provider_sport=SPORT.get(row.get("sport"))
            eid=str(row.get("provider_event_id") or "")
            if provider_sport and eid:
                out.setdefault(provider_sport,set()).add(eid)
        if len(batch)<500:break
    else:
        raise StoreUnavailable("Forward entry metadata limit reached")
    return out


def prioritize(rows, targets, sport, forward_ids=None):
    # Match complete provider fixture identity, never infer from dates alone.
    # A target that matches multiple provider IDs is ambiguous and gets no boost.
    priority={}
    fixtures={}
    forward_ids={str(x) for x in (forward_ids or ())}
    for event in rows:
        eid=str(event.get("id",""))
        if eid in forward_ids:
            priority.setdefault(eid,set()).add("forward_entry")
        key=(team_name(event.get("home_team")),team_name(event.get("away_team")))
        fixtures.setdefault(key,[]).append(event)
    for (provider_sport,home,away,start),kinds in targets.items():
        if provider_sport!=sport:
            continue
        matches=[e for e in fixtures.get((home,away),[]) if abs((stamp(e["commence_time"])-start).total_seconds())<=1800]
        if len(matches)==1:
            priority.setdefault(str(matches[0]["id"]),set()).update(kinds)
    return priority


def eligible_events(rows,now):
    valid={}
    for event in rows:
        eid=str(event.get("id","")); start=stamp(event.get("commence_time"))
        if eid.isdigit() and event.get("status")=="final" and start and now-dt.timedelta(days=30)<start<now:
            valid[eid]=event
    return list(valid.values())


def choose_events(rows, known, now, limit, targets=None, sport=None, forward_ids=None):
    eligible=eligible_events(rows,now)
    ordered=sorted((e for e in eligible if str(e["id"]) not in known),key=lambda e:(stamp(e["commence_time"]),str(e["id"])))
    priority=prioritize(eligible,targets or {},sport,forward_ids)
    output=[]
    # Preserve expiring history with one reserved oldest slot per four.
    # Remaining capacity prefers games with both frozen game and prop coverage,
    # then either kind, retaining chronological tie-breaking and the old
    # newest/oldest fallback. No extra API requests or hindsight selection.
    while ordered and len(output)<limit:
        if len(output)%4==0 or not priority:
            selected=ordered[0] if len(output)%2==0 or priority else ordered[-1]
        else:
            ranked=[e for e in ordered if priority.get(str(e["id"]))]
            selected=max(ranked,key=lambda e:(len(priority[str(e["id"])]),stamp(e["commence_time"]),str(e["id"]))) if ranked else ordered[-1]
        ordered.remove(selected)
        output.append(selected)
    return output


def collect(store,api,per_sport=2,now=None,targets=None,forward_ids=None):
    now=now or dt.datetime.now(UTC)
    cutoff=(now-dt.timedelta(days=30)).isoformat()
    known=store._request("prop_shop_odds_history_events?select=sport,provider_event_id&commence_time=gte."+urllib.parse.quote(cutoff,safe="")+"&limit=1000")
    if not isinstance(known,list): raise StoreUnavailable("History metadata unavailable")
    report=[]
    for sport in MARKETS:
        summary={"sport":sport,"events_saved":0,"events_skipped":0,"events_failed":0,
                 "closing_quotes":0,"graded_outcomes":0,
                 "targeted_games_selected":0,"dual_coverage_games_selected":0,
                 "forward_entries_selected":0,"recent_unseen":0,"recent_saved":0,
                 "recent_remaining":0,"older_unseen":0}
        try:
            scores=api.get("/sports/"+sport+"/scores",days_from=30)
            if not isinstance(scores,list): raise ProviderUnavailable("Malformed score history")
        except ProviderUnavailable as exc:
            summary["sport_error"]=str(exc)
            report.append(summary)
            continue
        ids={str(x["provider_event_id"]) for x in known if x["sport"]==sport}
        fids=(forward_ids or {}).get(sport,set())
        eligible=eligible_events(scores,now)
        unseen=[e for e in eligible if str(e["id"]) not in ids]
        recent_cutoff=now-dt.timedelta(hours=48)
        recent_unseen=[e for e in unseen if stamp(e["commence_time"])>=recent_cutoff]
        new=choose_events(scores,ids,now,per_sport,targets,sport,fids)
        priorities=prioritize(eligible,targets or {},sport,fids)
        saved=skipped=failed=quotes=grades=0;saved_ids=set()
        errors={}
        for event in new:
            eid=str(event["id"]); start=stamp(event["commence_time"])
            path="/sports/"+sport+"/events/"+eid
            closing=[]
            actual=[]
            event_failed=False
            try:
                closing=closing_rows(sport,api.get(path+"/odds/closing",bookmakers="hardrock",
                    markets=",".join([*GAME_MARKETS,*MARKETS[sport]])),start)
            except ProviderUnavailable as exc:
                errors[str(exc)]=errors.get(str(exc),0)+1
                event_failed=True
            try:
                actual=grade_rows(sport,api.get(path+"/results",bookmakers="hardrock",
                    markets=",".join(MARKETS[sport])),start,expected_event=eid)
            except ProviderUnavailable as exc:
                errors[str(exc)]=errors.get(str(exc),0)+1
                event_failed=True
            if event_failed:
                failed+=1
            if not actual:
                skipped+=1
                continue
            # Grades are independent of closing quotes. Keep whatever closing
            # history is available, including an empty list when it is missing.
            store._request("prop_shop_odds_history_events?on_conflict=sport,provider_event_id",{
                "sport":sport,"provider_event_id":eid,"commence_time":start.isoformat(),
                "home":event["home_team"],"away":event["away_team"],
                "retrieved_at":dt.datetime.now(UTC).isoformat(),
                "closing_quote_count":len(closing),"graded_outcome_count":len(actual),
                "closing":closing,"grades":actual},upsert=True)
            saved+=1;saved_ids.add(eid);quotes+=len(closing);grades+=len(actual)
        summary.update({"events_saved":saved,"events_skipped":skipped,"events_failed":failed,
                       "closing_quotes":quotes,"graded_outcomes":grades,
                       "targeted_games_selected":sum(bool(priorities.get(str(e["id"]))) for e in new),
                       "dual_coverage_games_selected":sum(len(priorities.get(str(e["id"]),set()))==2 for e in new),
                       "forward_entries_selected":sum(bool(priorities.get(str(e["id"]),set()) & {"forward_entry"}) for e in new),
                       "recent_unseen":len(recent_unseen),
                       "recent_saved":sum(str(e["id"]) in saved_ids for e in recent_unseen),
                       "recent_remaining":sum(str(e["id"]) not in saved_ids for e in recent_unseen),
                       "older_unseen":len(unseen)-len(recent_unseen)})
        if errors: summary["errors"]=errors
        report.append(summary)
    return report


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--per-sport",type=int,default=2,choices=range(1,17))
    args=parser.parse_args()
    store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY"))
    targets=read_targets(store)
    forward_ids=read_forward_ids(store)
    with store.writer_lease(300) as renew:
        if not renew:
            print("PRIVATE_HISTORY_SUMMARY:",json.dumps({"report":[],"provider_requests":0,"status":"WRITER_BUSY"}))
            return
        api=HistoryAPI(os.environ.get("PROPLINE_API_KEY"),2+4*args.per_sport,renew=renew)
        # If current shared quota is already in reserve, do not even make a scores request.
        manifests=store._request("prop_shop_odds_board_manifest?select=quota")
        if not isinstance(manifests,list):raise StoreUnavailable("Private quota metadata unavailable")
        quotas=[r["quota"] for r in manifests if isinstance(r.get("quota"),dict) and reserve_reached(r["quota"],dt.datetime.now(UTC))]
        if quotas:
            print("PRIVATE_HISTORY_SUMMARY:",json.dumps({"report":[],"provider_requests":0,"status":"QUOTA_RESERVE"}))
            return
        report=collect(store,api,args.per_sport,targets=targets,forward_ids=forward_ids)
        failed=sum(int(r.get("events_failed",0)) for r in report)+sum(bool(r.get("sport_error")) for r in report)
        summary={"report":report,"provider_requests":api.calls,"quota":api.quota}
        if failed: summary["status"]="PARTIAL_FAILURE"
        print("PRIVATE_HISTORY_SUMMARY:",json.dumps(summary))
        recent_saved=sum(int(r.get("recent_saved",0)) for r in report)
        recent_remaining=sum(int(r.get("recent_remaining",0)) for r in report)
        if recent_saved:
            print("HISTORY_CATCHUP_FILLED:",json.dumps({"recent_events_saved":recent_saved,"events_saved":sum(int(r.get("events_saved",0)) for r in report)},separators=(",",":")))
        if recent_remaining:
            print("HISTORY_CATCHUP_UNRECOVERABLE:",json.dumps({"recent_events_remaining":recent_remaining,"provider_failures":failed,"status":"needs_next_run_or_manual_capture"},separators=(",",":")))
        if failed:
            raise ProviderUnavailable("History capture had provider failures; partial results saved")


if __name__=="__main__":
    try: main()
    except (ProviderUnavailable,StoreUnavailable) as exc: raise SystemExit(str(exc)) from None
