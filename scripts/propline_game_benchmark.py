"""Private, observational comparison of frozen game forecasts to opening and closing markets.
No provider calls, predictions, bets, raw prices, or automatic model adjustments.
"""
import collections
import datetime as dt
import json
import os
import urllib.parse
from pathlib import Path

from scripts.propline_price_benchmark import NFL_NAMES, SPORT, normalize, number
from scripts.propline_provider import stamp, valid_price
from scripts.propline_store import PrivateStore, StoreUnavailable, UTC


def team(sport, value):
    code = str(value or "").upper()
    if sport == "NFL":
        code = {"LA": "LAR", "JAC": "JAX", "WSH": "WAS"}.get(code, code)
        value = NFL_NAMES.get(code, value)
    return normalize(str(value or "").lower().replace("los angeles", "la"))


def valid_forecast(row):
    captured, start, graded = map(stamp, (row.get("captured_at"), row.get("starts_at"), row.get("graded_at")))
    f = row.get("forecast") or {}
    probabilities = f.get("probabilities") or {}
    probs = [probabilities.get(key) for key in ("home", "away", "tie")]
    return (
        row.get("sport") in SPORT and row.get("game_id") and row.get("model_version")
        and row.get("draws") == 100000 and captured and start and graded and captured < start <= graded
        and all(isinstance(row.get(k), int) and not isinstance(row[k], bool) and row[k] >= 0 for k in ("actual_home", "actual_away"))
        and all(number(f.get(k)) for k in ("margin", "total"))
        and all(number(p) and 0 <= p <= 1 for p in probs) and abs(sum(probs)-1) < 1e-6
        and team(row["sport"], row.get("home")) and team(row["sport"], row.get("away"))
        and team(row["sport"], row["home"]) != team(row["sport"], row["away"])
    )


def scheduled_rows(ledger):
    for r in ledger.get("records", []):
        grade = r.get("grade") or {}; actual = grade.get("actual") or {}
        mode = r.get("mode")
        if mode not in ("ui-strength", "ui-fallback", "ui-unanchored", "matchup", "matchup-lineup", "candidate-shadow"):
            continue
        if (r.get("forecast") or {}).get("basis") != "simulated-score-v1":
            continue
        yield {**r, "cohort": "scheduled_candidate" if mode == "candidate-shadow" else "scheduled_primary",
               "home": r.get("home_team"), "away": r.get("away_team"),
               "graded_at": grade.get("graded_at"), "actual_home": actual.get("home"),
               "actual_away": actual.get("away")}


def interactive_rows(forecasts, grades):
    by_id = {g["forecast_id"]: g for g in grades}
    for row in forecasts:
        g = by_id.get(row["id"])
        if g and row.get("source") == "interactive" and row.get("replay_verified") is True:
            snap = row.get("input_snapshot") or {}
            yield {**row, **g, "cohort": "interactive", "starts_at": row.get("tipoff"),
                   "home": row.get("home", snap.get("home")), "away": row.get("away", snap.get("away"))}


def first_rows(rows):
    out = {}
    for row in rows:
        if not valid_forecast(row):
            continue
        key = (row["sport"],row["cohort"],str(row["game_id"]))
        old = out.get(key)
        if not old or stamp(row["captured_at"]) < stamp(old["captured_at"]):
            out[key] = row
    return list(out.values())


def matching_events(row, events):
    sport = row["sport"]; start = stamp(row["starts_at"])
    return [e for e in events if e.get("sport") == SPORT[sport]
            and team(sport,e.get("home")) == team(sport,row["home"])
            and team(sport,e.get("away")) == team(sport,row["away"])
            and stamp(e.get("commence_time")) and abs((stamp(e["commence_time"])-start).total_seconds()) <= 1800]


def main_pair(row, event, market):
    """A complete, unambiguous, fresh main closing market only."""
    start = min(stamp(row["starts_at"]), stamp(event["commence_time"]))
    captured = stamp(row["captured_at"])
    home, away = (team(row["sport"],row[k]) for k in ("home","away"))
    sides = (home,away) if market != "totals" else ("over","under")
    quotes = collections.defaultdict(list)
    for q in event.get("closing") or []:
        if q.get("market") != market or q.get("line_type") != "main" or q.get("is_stale") is not False or not valid_price(q.get("price")):
            continue
        closed = stamp(q.get("closing_at")); seen = stamp(q.get("closing_last_seen_at")) or closed
        if not closed or not seen or not closed <= seen <= start or not captured <= seen or start-seen > dt.timedelta(minutes=30):
            continue
        side = team(row["sport"],q.get("side")) if market != "totals" else normalize(q.get("side"))
        if side not in sides:
            continue
        line = q.get("line")
        if market != "h2h" and not number(line):
            continue
        if market == "h2h" and line is not None:
            continue
        quotes[side].append((line,q["price"]))
    if any(len(set(quotes[s])) != 1 for s in sides):
        return None
    a,b = (quotes[s][0] for s in sides)
    if market == "spreads" and a[0] != -b[0]:
        return None
    if market == "totals" and (a[0] != b[0] or a[0]<=0):
        return None
    return a,b


def opening_pair(row, event, market, after_forecast=False):
    """Reconstruct the documented opening snapshot, not an offer at forecast time.

    The provider archive is retrieved later. Require both sides to have the
    same opening timestamp before kickoff. Default: no later than capture.
    Later openings are a separate research cohort using the old frozen model.
    Closing prices and closing points must never substitute for opening fields.
    The main label describes the archived closing outcome, not necessarily the
    opening main market; these observations are diagnostic only.
    """
    start=min(stamp(row["starts_at"]),stamp(event["commence_time"]))
    captured=stamp(row["captured_at"])
    home,away=(team(row["sport"],row[k]) for k in ("home","away"))
    sides=(home,away) if market!="totals" else ("over","under")
    quotes=collections.defaultdict(set)
    for q in event.get("closing") or []:
        if q.get("market")!=market or q.get("line_type")!="main" or q.get("is_stale") is not False:
            continue
        opened=stamp(q.get("opening_at"))
        closed=stamp(q.get("closing_at"))
        price=q.get("opening_price")
        if not opened or not closed or not captured<start or not opened<=closed<=start or opened>=start or not valid_price(price):
            continue
        if after_forecast and not captured<opened<=captured+dt.timedelta(days=7):
            continue
        if not after_forecast and opened>captured:
            continue
        side=team(row["sport"],q.get("side")) if market!="totals" else normalize(q.get("side"))
        if side not in sides:
            continue
        # In particular a missing opening_line is not the closing line.
        line=q.get("opening_line")
        if market!="h2h" and not number(line):
            continue
        if market=="h2h" and line is not None:
            continue
        quotes[side].add((line,price,opened))
    if any(len(quotes[side])!=1 for side in sides):
        return None
    a,b=(next(iter(quotes[side])) for side in sides)
    if a[2]!=b[2]:
        return None
    if market=="spreads" and a[0]!=-b[0]:
        return None
    if market=="totals" and (a[0]!=b[0] or a[0]<=0):
        return None
    return a,b


def implied(price):
    return -price/(-price+100) if price < 0 else 100/(price+100)


def relative_outcome(projected, observed, line):
    # Only directional classification relative to a line, not a wager or ROI.
    if abs(projected-line)<1e-9:
        return "pass"
    if abs(observed-line)<1e-9:
        return "push"
    return "correct" if (projected>line)==(observed>line) else "incorrect"


def summarize(rows, events, snapshot="closing", after_forecast=False):
    pair_fn=(lambda row,event,market:opening_pair(row,event,market,after_forecast)) if snapshot=="opening" else main_pair
    metrics = collections.defaultdict(list); counts=collections.Counter()
    margin_samples=[]; ages=collections.defaultdict(list); model_ages=collections.defaultdict(list)
    same_point=collections.Counter(); compared_point=collections.Counter()
    used = set()
    for row in sorted(rows,key=lambda r: stamp(r["captured_at"])):
        matches=matching_events(row,events)
        if len(matches)!=1:
            counts["no_unique_history_event"]+=1;continue
        event=matches[0]
        eid=event["provider_event_id"]
        if eid in used:
            counts["duplicate_provider_fixture"]+=1;continue
        used.add(eid);counts["matched_games"]+=1
        f=row["forecast"]; hm,aw=row["actual_home"],row["actual_away"]
        margin=hm-aw;total=hm+aw
        for market, field, actual in (("spreads","margin",margin),("totals","total",total)):
            pair=pair_fn(row,event,market)
            if pair is None:
                counts["missing_"+market]+=1;continue
            line=-pair[0][0] if market=="spreads" else pair[0][0]
            metrics[market].append((abs(f[field]-actual),abs(line-actual),relative_outcome(f[field],actual,line)))
            if snapshot=="opening":
                comparison_at=max(stamp(row["captured_at"]),pair[0][2])
                ages[market].append((comparison_at-pair[0][2]).total_seconds()/3600)
                model_ages[market].append((comparison_at-stamp(row["captured_at"])).total_seconds()/3600)
                closing_pair=main_pair(row,event,market)
                if closing_pair is not None:
                    compared_point[market]+=1
                    same_point[market]+=int(pair[0][0]==closing_pair[0][0])
                if market=="spreads":
                    margin_samples.append({"id":str(row["game_id"]),"day":stamp(row["starts_at"]).date().isoformat(),
                        "recorded_at":comparison_at,"graded_at":stamp(row["graded_at"]),
                        "margin_research":(f[field],line,actual)})
        pair=pair_fn(row,event,"h2h")
        if pair is None:
            counts["missing_h2h"]+=1;continue
        p=f["probabilities"]; den=p["home"]+p["away"]
        if margin==0 or den<=0:
            counts["moneyline_tie_or_undefined"]+=1;continue
        if snapshot=="opening":
            comparison_at=max(stamp(row["captured_at"]),pair[0][2])
            ages["h2h"].append((comparison_at-pair[0][2]).total_seconds()/3600)
            model_ages["h2h"].append((comparison_at-stamp(row["captured_at"])).total_seconds()/3600)
        imp=[implied(a[1]) for a in pair]
        market_p=imp[0]/sum(imp);model_p=p["home"]/den;outcome=float(margin>0)
        metrics["h2h"].append(((model_p-outcome)**2,(market_p-outcome)**2))
    def mean(v):return round(sum(v)/len(v),5) if v else None
    result={"eligible_unique_forecasts":len(rows),"coverage":dict(counts)}
    for market in ("spreads","totals"):
        x=metrics[market]
        result[market]={"games":len(x),"model_mae":mean([a[0] for a in x]),snapshot+"_market_mae":mean([a[1] for a in x]),"model_line_direction":dict(collections.Counter(a[2] for a in x))}
    x=metrics["h2h"]
    result["moneyline"]={"decided_games":len(x),"model_conditional_brier":mean([a[0] for a in x]),"no_vig_"+snapshot+"_brier":mean([a[1] for a in x])}
    if snapshot=="opening":
        # Import locally: forward capture also imports benchmark helpers.
        from scripts.propline_game_forward import margin_calibration_research
        result["mean_opening_age_at_comparison_hours"]={market:mean(ages[market]) for market in ("spreads","totals","h2h")}
        result["mean_model_age_at_comparison_hours"]={market:mean(model_ages[market]) for market in ("spreads","totals","h2h")}
        result["opening_timing"]="later_pregame" if after_forecast else "at_forecast"
        # The provider returns opening fields per archived outcome; the
        # current/closing main flag is not proof of the historical main line.
        # Selection can therefore condition on a later line. Report descriptive
        # candidate comparisons, but never train/select or declare readiness.
        audit=margin_calibration_research([{**x,"recorded_at":None,"graded_at":None} for x in margin_samples])
        audit["status"]="ARCHIVE_DIAGNOSTIC_ONLY"
        audit["validation"]={"status":"BLOCKED_HISTORICAL_MAIN_LINE_UNVERIFIED"}
        result["margin_calibration_research"]=audit
        result["opening_main_line_verified"]=False
        result["opening_closing_point_diagnostic"]={market:{"matched_both":compared_point[market],
            "same_point":same_point[market]} for market in ("spreads","totals")}
    return result


def benchmark(rows,events):
    groups=collections.defaultdict(list);opening_groups=collections.defaultdict(list)
    for row in first_rows(rows):
        groups[row["sport"],row["cohort"]].append(row)
        signature=str(row.get("engine_version") or row["model_version"])
        opening_groups[row["sport"],row["cohort"],row["model_version"],signature].append(row)
    return {"status":"OBSERVATIONAL_ONLY_NO_PROMOTION","history_events":len(events),
            "groups":[{"sport":sport,"cohort":cohort,"model_versions":len({r["model_version"] for r in group}),**summarize(group,events)}
                      for (sport,cohort),group in sorted(groups.items())],
            "opening_groups":[{"sport":sport,"cohort":cohort,"model_version":version,"engine_signature":signature,
                               **summarize(group,events,"opening")}
                              for (sport,cohort,version,signature),group in sorted(opening_groups.items())],
            "later_opening_groups":[{"sport":sport,"cohort":cohort,"model_version":version,"engine_signature":signature,
                               **summarize(group,events,"opening",after_forecast=True)}
                              for (sport,cohort,version,signature),group in sorted(opening_groups.items())],
            "limits":["Closing markets may contain later pregame information than the frozen model.",
                      "Opening comparisons require exact two-sided opening timestamps and use only opening fields. At-forecast opening fields predate capture; later-pregame opening fields postdate capture but predate start, and are paired with the old frozen forecast. They are not verified offers available at capture.",
                      "Historical opening fields describe archived outcomes; the closing main label does not establish opening main-line identity. All calibration candidates are descriptive only; training/selection is blocked on this archive. Separate contemporaneous market history is needed.",
                      "Paired MAE compares actual points; Brier conditions both moneyline probabilities on a decided game.",
                      "First graded full simulation per physical game and cohort; cohorts may overlap and must not be pooled.",
                      "No inferred entry price, traded return, or automatic model changes."]}


def pages(store,table,select,order):
    for offset in range(0,100000,100):
        q=urllib.parse.urlencode({"select":select,"order":order,"limit":100,"offset":offset})
        rows=store._request(table+"?"+q)
        if not isinstance(rows,list) or len(rows)>100:
            raise StoreUnavailable("Invalid benchmark page")
        yield from rows
        if len(rows)<100:return
    raise StoreUnavailable("Benchmark pagination safety limit reached")


def main(*,nba_main_projection=False):
    store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
    ledger=json.loads(Path("data/game_simulator_learning.json").read_text())
    forecasts=list(pages(store,"game_simulator_forecasts","id,sport,game_id,tipoff,captured_at,model_version,draws,source,home:input_snapshot->>home,away:input_snapshot->>away,forecast","id.asc"))
    verified={r["forecast_id"] for r in pages(store,"game_simulator_replay_receipts","forecast_id,status","ticket_id.asc") if r.get("status")=="VERIFIED" and r.get("forecast_id")}
    forecasts=[{**r,"replay_verified":r["id"] in verified} for r in forecasts]
    grades=list(pages(store,"game_simulator_grades","forecast_id,graded_at,actual_home,actual_away","forecast_id.asc"))
    rows=first_rows([*scheduled_rows(ledger),*interactive_rows(forecasts,grades)])
    metadata=list(pages(store,"prop_shop_odds_history_events","sport,provider_event_id,home,away,commence_time","sport.asc,provider_event_id.asc"))
    needed={(e["sport"],e["provider_event_id"]) for r in rows for e in matching_events(r,metadata)}
    for e in metadata:
        if (e["sport"],e["provider_event_id"]) in needed:
            if nba_main_projection and e["sport"]=="basketball_nba":
                from scripts.v2_nba_main_game_history import read_main_history
                e["closing"]=read_main_history(store,e)
                continue
            q=urllib.parse.urlencode({"select":"closing","sport":"eq."+e["sport"],"provider_event_id":"eq."+str(e["provider_event_id"])})
            result=store._request("prop_shop_odds_history_events?"+q)
            if not isinstance(result,list) or len(result)!=1:raise StoreUnavailable("Missing closing history")
            e["closing"]=result[0]["closing"]
    print("PRIVATE_GAME_MARKET_BENCHMARK:",json.dumps(benchmark(rows,metadata),allow_nan=False,separators=(",",":")))
    from scripts.propline_historical_learning import historical_report
    print("PRIVATE_HISTORICAL_GAME_LEARNING:",json.dumps(historical_report(rows,metadata),allow_nan=False,separators=(",",":")))


if __name__=="__main__":
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument("--nba-main-projection",action="store_true",help="Use the explicitly deployed NBA-only narrow archive RPC")
    args=parser.parse_args()
    try:main(nba_main_projection=args.nba_main_projection)
    except StoreUnavailable as exc:raise SystemExit(str(exc)) from None

