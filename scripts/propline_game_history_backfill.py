"""Persist retrospective game reference pairs, never a live main-line feed.

Use the tested full-history probe to reconstruct simultaneous opposing
snapshots. Archive only derived reference values, timestamps and immutable
forecast/result identity. Missing observations are retained as attempts to
avoid selectively repeating requests until a favorable snapshot appears.
"""
import collections
import datetime as dt
import hashlib
import json
import os
from pathlib import Path

from scripts.propline_game_benchmark import first_rows, scheduled_rows, matching_events, relative_outcome, pages, team, valid_forecast
from scripts.propline_game_history_probe import historical_pairs, BUFFER, LOOKBACK, MAX_DELAY, MARKETS
from scripts.propline_game_forward import margin_calibration_research, projection_stage, projection_stage_summary
from scripts.propline_history import HistoryAPI, eligible_events
from scripts.propline_provider import ProviderUnavailable, stamp, reserve_reached
from scripts.propline_price_benchmark import SPORT
from scripts.propline_store import PrivateStore, StoreUnavailable, UTC

TABLE="prop_shop_historical_game_references"
VERSION="synchronized-balanced-v1"
PER_SPORT=12
FIELDS={"spreads":("spread_ref","spread_at"),"totals":("total_ref","total_at"),"h2h":("ml_ref","ml_at")}


def identity(sport,provider_event_id):
    return hashlib.sha256(json.dumps([VERSION,sport,str(provider_event_id)],separators=(",",":")).encode()).hexdigest()



def discover_events(api, archived, now=None):
    """Find graded game fixtures directly, independent of player prop history.

    Join only provider identity and pregame metadata. No score or settlement
    values are taken from discovery; the frozen ledger supplies the grade.
    """
    now=now or dt.datetime.now(UTC)
    merged={}
    def add(event):
        sport=event["sport"]
        key=(sport,str(event["provider_event_id"]))
        prior=merged.get(key)
        if prior:
            league=next(k for k,v in SPORT.items() if v==sport)
            if any(team(league,prior[k])!=team(league,event[k]) for k in ("home","away")) or abs((stamp(prior["commence_time"])-stamp(event["commence_time"])).total_seconds())>1800:
                raise ProviderUnavailable("Conflicting historical fixture identity")
            # Use the earlier cutoff if timestamps were revised.
            if stamp(prior["commence_time"])<=stamp(event["commence_time"]):
                return
        merged[key]=event
    for event in archived:
        add(event)
    discovered=0
    for sport in SPORT.values():
        scores=api.get("/sports/"+sport+"/scores",days_from=30)
        if not isinstance(scores,list) or any(not isinstance(e,dict) for e in scores):
            raise ProviderUnavailable("Malformed historical score discovery")
        for e in scores:
            if not eligible_events([e],now) or not e.get("home_team") or not e.get("away_team"):
                continue
            key=(sport,str(e["id"]))
            if key not in merged:
                discovered+=1
            add({"sport":sport,"provider_event_id":str(e["id"]),
                 "home":e["home_team"],"away":e["away_team"],"commence_time":e["commence_time"]})
    return list(merged.values()),discovered

def select_targets(ledger, events, known, per_sport=PER_SPORT):
    selected=[]; used={r["entry_key"] for r in known}; counts=collections.Counter()
    fixtures={(r["sport"],str(r["game_id"]),stamp(r["forecast_start"])) for r in known}
    rows=sorted(first_rows(scheduled_rows(ledger)),key=lambda r:(stamp(r["starts_at"]),str(r["game_id"])))
    for row in rows:
        sport=row["sport"]
        if row["cohort"]!="scheduled_primary" or counts[sport]>=per_sport or not row.get("key"):
            continue
        matches=matching_events(row,events)
        if len(matches)!=1:
            continue
        event=matches[0]; key=identity(sport,event["provider_event_id"])
        fixture=(sport,str(row["game_id"]),stamp(row["starts_at"]))
        cutoff=min(stamp(row["starts_at"]),stamp(event["commence_time"]))
        if key in used or fixture in fixtures or stamp(row["captured_at"])>=cutoff-BUFFER:
            continue
        used.add(key);fixtures.add(fixture);counts[sport]+=1;selected.append((row,event))
    return selected


def make_entry(row,event,evidence):
    captured=stamp(row["captured_at"]); start=stamp(row["starts_at"])
    tipoff=min(start,stamp(event["commence_time"]))
    f=row["forecast"]; prob=f["probabilities"]; den=prob["home"]+prob["away"]
    entry={"entry_key":identity(row["sport"],event["provider_event_id"]),"reference_version":VERSION,
           "sport":row["sport"],"game_id":str(row["game_id"]),"forecast_ref":str(row["key"]),
           "model_version":row["model_version"],"engine_signature":str(row.get("engine_version") or row["model_version"]),
           "provider_event_id":str(event["provider_event_id"]),"forecast_at":captured.isoformat(),
           "forecast_start":start.isoformat(),"tipoff":tipoff.isoformat(),"graded_at":stamp(row["graded_at"]).isoformat(),
           "actual_home":row["actual_home"],"actual_away":row["actual_away"],"model_margin":f["margin"],
           "model_total":f["total"],"model_home_probability":prob["home"]/den if den>0 else None}
    for market,(value_field,at_field) in FIELDS.items():
        ref=evidence.get(market)
        entry[value_field]=ref["value"] if ref else None
        entry[at_field]=ref["at"].isoformat() if ref else None
    return entry


def backfill(store,api,selected):
    coverage=collections.Counter()
    for row,event in selected:
        captured=stamp(row["captured_at"])
        end=min(stamp(row["starts_at"])-BUFFER,stamp(event["commence_time"])-BUFFER,captured+MAX_DELAY)
        if captured>=end:
            continue
        data=api.get("/sports/"+event["sport"]+"/events/"+str(event["provider_event_id"])+"/odds/history",
            bookmakers="hardrock",markets=",".join(MARKETS),
            **{"from":(captured-LOOKBACK).isoformat(),"to":end.isoformat()})
        if not isinstance(data,dict):
            raise ProviderUnavailable("Historical game history shape unsupported; no attempt persisted")
        if data.get("redacted") is True:
            raise ProviderUnavailable("Historical game history was redacted; no attempt persisted")
        # A provider response with no history key is not evidence of a miss.
        if not isinstance(data.get("bookmakers"),list):
            raise ProviderUnavailable("Historical game history shape unsupported; no attempt persisted")
        evidence=historical_pairs(row,event,data)
        entry=make_entry(row,event,evidence)
        saved=store._request(TABLE+"?on_conflict=entry_key&select=entry_key",[entry],ignore_duplicates=True)
        if not isinstance(saved,list) or any(x.get("entry_key")!=entry["entry_key"] for x in saved) or len(saved)>1:
            raise StoreUnavailable("Invalid historical reference receipt")
        coverage["events_attempted"]+=1
        coverage["events_inserted"]+=len(saved)
        if saved:
            coverage[row["sport"]+"_events"]+=1
            for market in MARKETS:
                coverage["paired_"+market if market in evidence else "missing_"+market]+=1
    return {"counts":dict(coverage),"provider_requests":api.calls}


def summarize(entries, ledger=None):
    # An exact frozen forecast identity is required; duplicate keys are ambiguous.
    by_ref=collections.defaultdict(list)
    for row in scheduled_rows(ledger or {}):
        if row.get("key") and row["cohort"]=="scheduled_primary" and valid_forecast(row):
            by_ref[str(row["key"])].append(row)
    groups=collections.defaultdict(list); coverage=collections.Counter()
    for r in entries:
        if r.get("reference_version")!=VERSION:
            continue
        sport=r["sport"]; coverage[sport+"_events"]+=1
        captured=stamp(r["forecast_at"]); start=stamp(r["tipoff"]);graded=stamp(r["graded_at"]); retrieved=stamp(r["retrieved_at"])
        if not captured or not start or not graded or not retrieved or not captured<start<=graded<=retrieved:
            coverage["invalid_timing"]+=1;continue
        model_margin=r["model_margin"]; actual_margin=r["actual_home"]-r["actual_away"]
        for market,(value_field,at_field) in FIELDS.items():
            value=r.get(value_field); at=stamp(r.get(at_field))
            if value is None or not at:
                coverage[sport+"_missing_"+market]+=1;continue
            if not captured-LOOKBACK<=at<=min(start-BUFFER,captured+MAX_DELAY):
                coverage["invalid_snapshot_time"]+=1;continue
            timing="near_forecast" if at<=captured else "later_pregame"
            if market=="h2h":
                model=r["model_home_probability"]
                if model is None or not actual_margin:
                    coverage[sport+"_moneyline_tie_or_undefined"]+=1;continue
                actual=float(actual_margin>0)
                loss=((model-actual)**2,(value-actual)**2); direction=None
            else:
                model=model_margin if market=="spreads" else r["model_total"]
                actual=actual_margin if market=="spreads" else r["actual_home"]+r["actual_away"]
                loss=(abs(model-actual),abs(value-actual)); direction=relative_outcome(model,actual,value)
            group=(sport,r["model_version"],r["engine_signature"],timing,market)
            sample={"id":r["entry_key"],"day":stamp(r["forecast_start"]).date().isoformat(),
                    "recorded_at":max(captured,at),"graded_at":graded,"loss_pair":loss,"direction":direction}
            if market=="spreads":
                sample["margin_research"]=(model,value,actual)
                matches=by_ref.get(r["forecast_ref"],[])
                if len(matches)==1:
                    row=matches[0]
                    if (row["sport"]==sport and str(row["game_id"])==str(r["game_id"])
                            and str(row.get("engine_version") or row["model_version"])==r["engine_signature"]
                            and row["model_version"]==r["model_version"] and stamp(row["captured_at"])==captured
                            and stamp(row["starts_at"])==stamp(r["forecast_start"])
                            and stamp(row["graded_at"])==graded and row["actual_home"]==r["actual_home"]
                            and row["actual_away"]==r["actual_away"]):
                        sample["projection_stage"]=projection_stage(row,model,value,actual)
            groups[group].append(sample)
            coverage[sport+"_paired_"+market]+=1
    report=[]
    for (sport,version,signature,timing,market),rows in sorted(groups.items()):
        n=len(rows)
        item={"sport":sport,"model_version":version,"engine_signature":signature,"timing":timing,"market":market,
              "games":n,"metric":"conditional_brier" if market=="h2h" else "mae",
              "model_error":round(sum(x["loss_pair"][0] for x in rows)/n,5),
              "historical_reference_error":round(sum(x["loss_pair"][1] for x in rows)/n,5),
              "direction_counts":dict(collections.Counter(x["direction"] for x in rows if x["direction"]))}
        if market=="spreads":
            research=margin_calibration_research(rows)
            research["status"]="RETROSPECTIVE_REFERENCE_RESEARCH_ONLY"
            research["validation"]["status"]="RETROSPECTIVE_"+research["validation"]["status"]
            item["margin_calibration_research"]=research
            item["projection_stage_diagnostic"]=projection_stage_summary(rows)
        report.append(item)
    return {"status":"RETROSPECTIVE_REFERENCE_ONLY_NO_AUTOMATIC_PROMOTION","coverage":dict(coverage),"groups":report,
            "limits":["Archived synchronized, price-balanced references are not verified historical main lines or offers.",
                      "Historical calibration is exploratory; the archive was retrieved after games and cannot substitute for prospective validation.",
                      "First graded full scheduled primary forecast per physical game. Never pool engine versions or timing cohorts.",
                      "Only private derived references, no raw quote stream or automatic model changes."]}


def main():
    store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
    ledger=json.loads(Path("data/game_simulator_learning.json").read_text())
    events=list(pages(store,"prop_shop_odds_history_events","sport,provider_event_id,home,away,commence_time","sport.asc,provider_event_id.asc"))
    with store.writer_lease(300) as renew:
        if not renew:
            print("PRIVATE_GAME_HISTORY_BACKFILL:",json.dumps({"status":"WRITER_BUSY","provider_requests":0}));return
        # Read duplicate keys inside the lease before selecting targets.
        known=list(pages(store,TABLE,"entry_key,sport,game_id,forecast_start","entry_key.asc"))
        manifests=store._request("prop_shop_odds_board_manifest?select=quota")
        if not isinstance(manifests,list):
            raise StoreUnavailable("Private quota metadata unavailable")
        if any(isinstance(r.get("quota"),dict) and reserve_reached(r["quota"],dt.datetime.now(UTC)) for r in manifests):
            capture={"status":"QUOTA_RESERVE","provider_requests":0}
        else:
            api=HistoryAPI(os.environ.get("PROPLINE_API_KEY"),2+2*PER_SPORT,renew=renew)
            fixtures,discovered=discover_events(api,events)
            selected=select_targets(ledger,fixtures,known)
            capture=backfill(store,api,selected)
            capture.update({"new_fixture_metadata":discovered,"selected_games":len(selected)})
            if not selected:
                capture["status"]="NO_NEW_MATCHED_GAMES"
        print("PRIVATE_GAME_HISTORY_BACKFILL:",json.dumps(capture,allow_nan=False,separators=(",",":")))
    # Read-only aggregate outside the writer lease. No raw reference rows logged.
    entries=list(pages(store,TABLE,"*","entry_key.asc"))
    print("PRIVATE_GAME_HISTORY_DATASET:",json.dumps(summarize(entries,ledger),allow_nan=False,separators=(",",":")))


if __name__=="__main__":
    try:main()
    except (ProviderUnavailable,StoreUnavailable) as exc:raise SystemExit(str(exc)) from None

