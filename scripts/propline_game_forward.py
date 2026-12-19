"""Private prospective paired game-market research, not a production model.
No new provider calls. Forecasts and complete main markets are frozen before
start; only aggregate errors leave the private store.
"""
import collections
import datetime as dt
import hashlib
import json
import os
from pathlib import Path

from scripts.propline_game_benchmark import (
    scheduled_rows, matching_events, team, implied, valid_forecast, pages
)
from scripts.propline_forward_entries import AGE, BUFFER, current_events, read_quotes, read_pages
from scripts.propline_price_benchmark import SPORT, number, normalize
from scripts.propline_provider import stamp, valid_price
from scripts.propline_store import PrivateStore, StoreUnavailable, UTC

TABLE = "prop_shop_game_forward_markets"
MARKETS = ("spreads", "totals", "h2h")
WEIGHTS = (0, .25, .5, 1)
WINDOW = dt.timedelta(minutes=15)


def usable(row):
    # Reuse the existing full-scale forecast validation without requiring a
    # future grade. These synthetic fields are validation only, never evidence.
    return bool(valid_forecast({**row, "graded_at": row.get("starts_at"),
                                "actual_home": 0, "actual_away": 0}))


def all_rows(ledger, forecasts, grades):
    yield from scheduled_rows(ledger)
    # Include ungraded verified interactive forecasts in the capture phase.
    by_id = {g["forecast_id"]: g for g in grades}
    for r in forecasts:
        if r.get("source") != "interactive":
            continue
        yield {**r, **by_id.get(r["id"], {}), "cohort": "interactive",
               "starts_at": r["tipoff"], "forecast_ref": r["id"]}


def ref(row):
    return str(row.get("forecast_ref") or row.get("key") or "")


def key(row, market):
    # One frozen pair per sport/physical game/cohort/market, no shopping across
    # model versions or repeated simulations. A reschedule has a new start.
    data = [row["sport"], row["cohort"], str(row["game_id"]),
            stamp(row["starts_at"]).isoformat(), market]
    return hashlib.sha256(json.dumps(data, separators=(",", ":")).encode()).hexdigest()


def eligible(rows, now):
    first = {}
    for r in rows:
        if not usable(r) or not ref(r):
            continue
        k = key(r, "fixture")
        if k not in first or (stamp(r["captured_at"]), ref(r)) < (stamp(first[k]["captured_at"]), ref(first[k])):
            first[k] = r
    for r in first.values():
        # No late repricing of a stale original forecast. The observation
        # window is fixed around its capture, not chosen using outcomes.
        if now-WINDOW <= stamp(r["captured_at"]) <= now < stamp(r["starts_at"])-BUFFER:
            yield r


def make_pair(row, event, quotes, market, now):
    if len(matching_events(row, [event])) != 1:
        return None
    start = min(stamp(row["starts_at"]), stamp(event["commence_time"]))
    captured, fetched = stamp(row["captured_at"]), stamp(event.get("fetched_at"))
    if not fetched or not captured <= now < start-BUFFER or not now-AGE+BUFFER <= fetched <= now or abs(fetched-captured)>WINDOW:
        return None
    home, away = (team(row["sport"], row[k]) for k in ("home", "away"))
    sides = ("over", "under") if market == "totals" else (home, away)
    found = collections.defaultdict(list)
    for q in quotes:
        observed = stamp(q.get("observed_at"))
        if (str(q.get("provider_event_id")) != str(event["provider_event_id"])
                or stamp(q.get("commence_time")) != stamp(event["commence_time"])
                or team(row["sport"], q.get("home")) != home or team(row["sport"], q.get("away")) != away
                or q.get("provider_market") != market or q.get("line_type") != "main"
                or q.get("player_name") is not None or not valid_price(q.get("american_odds"))
                or not observed or not now-AGE+BUFFER <= observed <= fetched
                or abs(observed-captured)>WINDOW):
            continue
        side = normalize(q.get("side")) if market == "totals" else team(row["sport"], q.get("side"))
        line = q.get("line")
        if side not in sides or (line is not None if market == "h2h" else not number(line)):
            continue
        found[side].append((line, q["american_odds"], observed))
    if any(len({(x[0], x[1]) for x in found[s]}) != 1 for s in sides):
        return None
    a,b = (max(found[s], key=lambda x:x[2]) for s in sides)
    if market == "spreads" and a[0] != -b[0]:
        return None
    if market == "totals" and (a[0] != b[0] or a[0] <= 0):
        return None
    f = row["forecast"]
    if market == "h2h":
        p = f["probabilities"]; den = p["home"]+p["away"]
        if den <= 0:
            return None
        model, baseline = p["home"]/den, implied(a[1])/(implied(a[1])+implied(b[1]))
    else:
        model = f["margin" if market == "spreads" else "total"]
        baseline = -a[0] if market == "spreads" else a[0]
    return {"entry_key":key(row,market),"sport":row["sport"],"cohort":row["cohort"],
            "game_id":str(row["game_id"]),"forecast_ref":ref(row),"model_version":row["model_version"],
            "provider_event_id":str(event["provider_event_id"]),"market":market,
            "forecast_at":captured.isoformat(),"forecast_start":stamp(row["starts_at"]).isoformat(),
            "tipoff":start.isoformat(),"board_fetched_at":fetched.isoformat(),
            "observed_at":min(a[2],b[2]).isoformat(),"last_observed_at":max(a[2],b[2]).isoformat(),
            "model_value":model,"market_value":baseline,"first_price":a[1],"second_price":b[1],
            "first_line":a[0],"second_line":b[0]}


def capture(store, rows, now=None):
    clock = (lambda:now) if now is not None else (lambda:dt.datetime.now(UTC))
    t=clock(); candidates=list(eligible(rows,t))
    report=collections.Counter(eligible_forecasts=len(candidates))
    if not candidates:
        return dict(report)
    keys={r["entry_key"] for r in read_pages(store,TABLE,{"select":"entry_key","tipoff":"gt."+t.isoformat(),"order":"entry_key.asc"},limit=500)}
    events=current_events(store,t); cache={}
    for row in candidates:
        markets=[m for m in MARKETS if key(row,m) not in keys]
        if not markets:
            report["previously_frozen"]+=1;continue
        matches=matching_events(row,events)
        if len(matches)!=1:
            report["no_unique_fixture"]+=1;continue
        event=matches[0]; event_key=(event["sport"],str(event["provider_event_id"]),event["fetched_at"])
        if event_key not in cache:
            cache[event_key]=read_quotes(store,event)
        pending=[p for m in markets if (p:=make_pair(row,event,cache[event_key],m,clock()))]
        report["missing_or_stale_market"]+=len(markets)-len(pending)
        t=clock()
        valid=[p for p in pending if stamp(p["tipoff"])>t+BUFFER and stamp(p["observed_at"])>=t-AGE+BUFFER and stamp(p["forecast_at"])>=t-WINDOW]
        report["expired_before_write"]+=len(pending)-len(valid)
        if valid:
            inserted=store._request(TABLE+"?on_conflict=entry_key&select=entry_key",valid,ignore_duplicates=True)
            if not isinstance(inserted,list) or not {x.get("entry_key") for x in inserted}<={x["entry_key"] for x in valid}:
                raise StoreUnavailable("Invalid game market evidence receipt")
            report["recorded"]+=len(inserted)
            keys.update(p["entry_key"] for p in valid)
    return dict(report)


def evaluate(entries, rows):
    grades={(r["sport"],r["cohort"],ref(r)):r for r in rows if ref(r) and valid_forecast(r)}
    groups=collections.defaultdict(list);seen=set();coverage=collections.Counter()
    for e in sorted(entries,key=lambda e:(stamp(e["forecast_at"]),e["entry_key"])):
        group=(e["sport"],e["cohort"],e["model_version"],e["market"])
        samples=groups[group]
        row=grades.get((e["sport"],e["cohort"],e["forecast_ref"]))
        if not row:
            coverage["awaiting_grade"]+=1;continue
        if (str(row["game_id"])!=e["game_id"] or row["model_version"]!=e["model_version"]
                or stamp(row["captured_at"])!=stamp(e["forecast_at"])
                or stamp(row["starts_at"])!=stamp(e["forecast_start"])):
            coverage["grade_mismatch"]+=1;continue
        fixture=(e["sport"],e["cohort"],e["market"],e["provider_event_id"])
        if fixture in seen:
            coverage["duplicate_fixture"]+=1;continue
        h,a=row["actual_home"],row["actual_away"]
        if e["market"]=="h2h" and h==a:
            coverage["tie_excluded"]+=1;continue
        seen.add(fixture)
        actual={"spreads":h-a,"totals":h+a,"h2h":float(h>a)}[e["market"]]
        model,market=e["model_value"],e["market_value"]
        values=[(1-w)*model+w*market for w in WEIGHTS]
        samples.append([((v-actual)**2 if e["market"]=="h2h" else abs(v-actual)) for v in values])
    out=[]
    for (sport,cohort,version,market),samples in sorted(groups.items()):
        errors={str(w):round(sum(s[i] for s in samples)/len(samples),5) if samples else None for i,w in enumerate(WEIGHTS)}
        out.append({"sport":sport,"cohort":cohort,"model_version":version,"market":market,
                    "games":len(samples),"metric":"conditional_brier" if market=="h2h" else "mae",
                    "errors_by_market_weight":errors,"status":"RESEARCH_ONLY"})
    return {"status":"NO_AUTOMATIC_PROMOTION","entries":len(entries),"coverage":dict(coverage),"groups":out,
            "limits":["First fresh complete market observed within 15 minutes of frozen forecast, before start; not necessarily simultaneous.",
                      "Weights 0%, 25%, 50%, 100% are fixed research comparisons, not tuned on outcomes.",
                      "Same paired games per metric; no pooling cohorts, no wagering ROI, no production adjustment."]}


def main():
    store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
    ledger=json.loads(Path("data/game_simulator_learning.json").read_text())
    forecasts=list(pages(store,"game_simulator_forecasts","id,sport,game_id,tipoff,captured_at,model_version,draws,source,home:input_snapshot->>home,away:input_snapshot->>away,forecast","id.asc"))
    grades=list(pages(store,"game_simulator_grades","forecast_id,graded_at,actual_home,actual_away","forecast_id.asc"))
    rows=list(all_rows(ledger,forecasts,grades))
    print("PRIVATE_GAME_FORWARD_CAPTURE:",json.dumps(capture(store,rows),separators=(",",":")))
    entries=list(pages(store,TABLE,"*","entry_key.asc"))
    print("PRIVATE_GAME_FORWARD_AGGREGATE:",json.dumps(evaluate(entries,rows),allow_nan=False,separators=(",",":")))


if __name__=="__main__":
    try:main()
    except StoreUnavailable as exc:raise SystemExit(str(exc)) from None
