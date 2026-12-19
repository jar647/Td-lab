"""Bounded read-only audit of actual timestamped PropLine game histories.

Snapshot-side synchronization is mandatory. Historical main flags are not
assumed to apply to every snapshot; spread/total references are the unique
most price-balanced simultaneous opposing pair, NOT a verified main line.
Only aggregate research counts/errors leave the private workflow.
"""
import collections
import datetime as dt
import json
import os
from pathlib import Path

from scripts.propline_game_benchmark import first_rows, scheduled_rows, matching_events, team, implied, relative_outcome, pages
from scripts.propline_history import HistoryAPI, outcomes
from scripts.propline_price_benchmark import number, normalize
from scripts.propline_provider import ProviderUnavailable, stamp, valid_price, reserve_reached
from scripts.propline_store import PrivateStore, StoreUnavailable, UTC

MARKETS=("spreads","totals","h2h")
PER_SPORT=4
BUFFER=dt.timedelta(minutes=2)
LOOKBACK=dt.timedelta(minutes=15)
MAX_DELAY=dt.timedelta(days=7)


def pairs_at(rows, market):
    """Choose a unique balanced reference without consulting outcomes/closing tags."""
    pairs=[]
    for line,prices in rows[0].items():
        other=-line if market=="spreads" else line
        opposite=rows[1].get(other,set())
        if len(prices)!=1 or len(opposite)!=1:
            continue
        a,b=next(iter(prices)),next(iter(opposite))
        pa,pb=implied(a),implied(b)
        probability=pa/(pa+pb)
        if market=="h2h":
            pairs.append((0,probability))
        elif abs(probability-.5)<=.06:
            pairs.append((abs(probability-.5),-line if market=="spreads" else line))
    if not pairs:
        return None
    pairs.sort()
    if len(pairs)>1 and abs(pairs[0][0]-pairs[1][0])<1e-9:
        return None
    return pairs[0][1]


def historical_pairs(row,event,data):
    captured=stamp(row["captured_at"])
    start=min(stamp(row["starts_at"]),stamp(event["commence_time"]))
    end=min(start-BUFFER,captured+MAX_DELAY)
    home,away=(team(row["sport"],row[k]) for k in ("home","away"))
    ticks=collections.defaultdict(lambda:(collections.defaultdict(set),collections.defaultdict(set)))
    for m,o in outcomes(data):
        market=m.get("key")
        if market not in MARKETS or o.get("description"):
            continue
        sides=(home,away) if market!="totals" else ("over","under")
        side=team(row["sport"],o.get("name")) if market!="totals" else normalize(o.get("name"))
        if side not in sides:
            continue
        for snap in o.get("snapshots") or []:
            at=stamp(snap.get("recorded_at")); price=snap.get("price")
            if not at or not captured-LOOKBACK<=at<=end or not valid_price(price):
                continue
            line=snap.get("point")
            if market=="h2h" and line is not None:
                continue
            if market!="h2h" and not number(line):
                continue
            if market=="totals" and line<=0:
                continue
            ticks[market,at][sides.index(side)][line].add(price)
    candidates=collections.defaultdict(list)
    for (market,at),prices in ticks.items():
        value=pairs_at(prices,market)
        if value is not None:
            candidates[market].append((at,value))
    result={}
    for market,options in candidates.items():
        before=[x for x in options if x[0]<=captured]
        at,value=max(before) if before else min(options)
        result[market]={"value":value,"at":at,"timing":"near_forecast" if before else "later_pregame"}
    return result


def targets(ledger,events):
    selected=[]; used=set(); counts=collections.Counter()
    rows=sorted(first_rows(scheduled_rows(ledger)),key=lambda r:stamp(r["starts_at"]),reverse=True)
    for row in rows:
        if row["cohort"]!="scheduled_primary" or counts[row["sport"]]>=PER_SPORT:
            continue
        matched=matching_events(row,events)
        if len(matched)!=1:
            continue
        event=matched[0]; key=(row["sport"],event["provider_event_id"])
        if key in used:
            continue
        used.add(key);counts[row["sport"]]+=1;selected.append((row,event))
    return selected


def audit(api,selected):
    coverage=collections.defaultdict(collections.Counter)
    records=collections.defaultdict(list)
    for row,event in selected:
        sport=row["sport"]; coverage[sport]["attempted"]+=1
        captured=stamp(row["captured_at"]); cutoff=min(stamp(row["starts_at"]),stamp(event["commence_time"]))-BUFFER
        end=min(captured+MAX_DELAY,cutoff)
        if captured>=end:
            coverage[sport]["no_eligible_window"]+=1;continue
        data=api.get("/sports/"+event["sport"]+"/events/"+str(event["provider_event_id"])+"/odds/history",
            bookmakers="hardrock",markets=",".join(MARKETS),
            **{"from":(captured-LOOKBACK).isoformat(),"to":end.isoformat()})
        if data.get("redacted") is True:
            coverage[sport]["redacted_history"]+=1;continue
        evidence=historical_pairs(row,event,data)
        margin=row["actual_home"]-row["actual_away"]
        forecast=row["forecast"]
        for market in MARKETS:
            ref=evidence.get(market)
            if not ref:
                coverage[sport]["no_synchronized_"+market]+=1;continue
            value=ref["value"]
            group=(sport,row["model_version"],str(row.get("engine_version") or row["model_version"]),ref["timing"],market)
            if market=="h2h":
                prob=forecast["probabilities"]; den=prob["home"]+prob["away"]
                if not margin or den<=0:
                    coverage[sport]["moneyline_tie_or_undefined"]+=1;continue
                actual=float(margin>0); model=prob["home"]/den
                records[group].append(((model-actual)**2,(value-actual)**2,None))
            else:
                actual=margin if market=="spreads" else row["actual_home"]+row["actual_away"]
                model=forecast["margin" if market=="spreads" else "total"]
                records[group].append((abs(model-actual),abs(value-actual),relative_outcome(model,actual,value)))
            coverage[sport]["paired_"+market]+=1
    groups=[]
    for (sport,version,signature,timing,market),values in sorted(records.items()):
        groups.append({"sport":sport,"model_version":version,"engine_signature":signature,"timing":timing,
            "market":market,"games":len(values),"metric":"conditional_brier" if market=="h2h" else "mae",
            "model_error":round(sum(x[0] for x in values)/len(values),5),
            "historical_reference_error":round(sum(x[1] for x in values)/len(values),5),
            "direction_counts":dict(collections.Counter(x[2] for x in values if x[2]))})
    return {"status":"RETROSPECTIVE_REFERENCE_ONLY_NO_PROMOTION","coverage":{k:dict(v) for k,v in coverage.items()},
            "groups":groups,"provider_requests":api.calls,
            "limits":["Full timestamp history, not closing-outcome opening fields. Select exact simultaneous opposing snapshots only.",
                      "Spread/total reference is a unique price-balanced pair, not proof of historical main line or executable price.",
                      "Select latest near-forecast pair or earliest later-pregame pair, separately; never use a postgame snapshot.",
                      "Small coverage audit, not a calibration training set. No automatic model changes or raw odds publication."]}


def main():
    store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
    ledger=json.loads(Path("data/game_simulator_learning.json").read_text())
    events=list(pages(store,"prop_shop_odds_history_events","sport,provider_event_id,home,away,commence_time","sport.asc,provider_event_id.asc"))
    selected=targets(ledger,events)
    with store.writer_lease(300) as renew:
        if not renew:
            print("PRIVATE_GAME_HISTORY_PROBE:",json.dumps({"status":"WRITER_BUSY","provider_requests":0}));return
        manifests=store._request("prop_shop_odds_board_manifest?select=quota")
        if not isinstance(manifests,list):raise StoreUnavailable("Private quota metadata unavailable")
        if any(isinstance(r.get("quota"),dict) and reserve_reached(r["quota"],dt.datetime.now(UTC)) for r in manifests):
            print("PRIVATE_GAME_HISTORY_PROBE:",json.dumps({"status":"QUOTA_RESERVE","provider_requests":0}));return
        api=HistoryAPI(os.environ.get("PROPLINE_API_KEY"),2*PER_SPORT,renew=renew)
        print("PRIVATE_GAME_HISTORY_PROBE:",json.dumps(audit(api,selected),allow_nan=False,separators=(",",":")))


if __name__=="__main__":
    try:main()
    except (ProviderUnavailable,StoreUnavailable) as exc:raise SystemExit(str(exc)) from None
