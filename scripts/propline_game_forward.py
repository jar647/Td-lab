"""Private prospective paired game-market research, not a production model.
No new provider calls. Forecasts and complete main markets are frozen before
start; only aggregate errors leave the private store.
"""
import collections
import datetime as dt
import hashlib
import json
import os
import random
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
MARGIN_MULTIPLIERS = (1, 1.5, 2)
# Fixed grid, independent of observed outcomes. Allow attenuation as well as
# amplification and retain the independent forecast as a separate benchmark.
MARGIN_CALIBRATION = ((1, 0), (.75, 0), (1.5, 0), (.75, .5), (1.5, .5), (1, 1))
WINDOW = dt.timedelta(minutes=15)
MAX_FORECAST_AGE = dt.timedelta(days=7)
MIN_TRAIN = 40
MIN_HOLDOUT = 40
MIN_DAYS = 10
MIN_RELATIVE_IMPROVEMENT = .03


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
        # A slate can be frozen days before the book opens. Keep the first
        # immutable forecast eligible for an actual pregame observation,
        # never replace it with a later forecast or a closing quote.
        if now-MAX_FORECAST_AGE+BUFFER <= stamp(r["captured_at"]) <= now < stamp(r["starts_at"])-BUFFER:
            yield r


def make_pair(row, event, quotes, market, now):
    if len(matching_events(row, [event])) != 1:
        return None
    start = min(stamp(row["starts_at"]), stamp(event["commence_time"]))
    captured, fetched = stamp(row["captured_at"]), stamp(event.get("fetched_at"))
    if not fetched or not captured <= now < start-BUFFER or not now-AGE+BUFFER <= fetched <= now or now-captured>MAX_FORECAST_AGE-BUFFER:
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
                or observed<captured-WINDOW):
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
        valid=[p for p in pending if stamp(p["tipoff"])>t+BUFFER and stamp(p["observed_at"])>=t-AGE+BUFFER and stamp(p["forecast_at"])>=t-MAX_FORECAST_AGE+BUFFER]
        report["expired_before_write"]+=len(pending)-len(valid)
        if valid:
            inserted=store._request(TABLE+"?on_conflict=entry_key&select=entry_key",valid,ignore_duplicates=True)
            if not isinstance(inserted,list) or not {x.get("entry_key") for x in inserted}<={x["entry_key"] for x in valid}:
                raise StoreUnavailable("Invalid game market evidence receipt")
            report["recorded"]+=len(inserted)
            inserted_keys={x["entry_key"] for x in inserted}
            for p in valid:
                if p["entry_key"] in inserted_keys:
                    report["recorded_"+p["sport"]+"_"+timing(p)]+=1
            keys.update(p["entry_key"] for p in valid)
    return dict(report)


def timing(entry):
    """Evidence timing reflects the market observation, not kickoff."""
    return ("near_forecast" if abs(stamp(entry["board_fetched_at"])-stamp(entry["forecast_at"]))<=WINDOW
            else "later_pregame")


def mean_loss(samples, i):
    return sum(x["loss"][i] for x in samples)/len(samples) if samples else None


def bootstrap_lower(samples, comparator, candidate):
    # A day is the resampling block, so several games on the same slate
    # cannot inflate confidence as if they were independent days.
    days=collections.defaultdict(list)
    for x in samples:
        days[x["day"]].append(x["loss"][comparator]-x["loss"][candidate])
    blocks=[days[k] for k in sorted(days)]
    rng=random.Random(6472026)
    estimates=[]
    for _ in range(2000):
        drawn=[rng.choice(blocks) for _ in blocks]
        estimates.append(sum(sum(b) for b in drawn)/sum(len(b) for b in drawn))
    # One-sided 97.5% lower bound against each of two comparators.
    return sorted(estimates)[50]


def readiness(samples, market, candidate_values=WEIGHTS, candidate_key="candidate_market_weight",
              candidate_indices=(1,2), comparators=(0,3), holdout_summary=None):
    # Select one fixed candidate on the first 40 graded games covering
    # at least 10 game dates. Only forecasts captured AFTER all those grades
    # were available can be a genuine out-of-sample validation.
    valid=[x for x in samples if x.get("loss") is not None and x.get("recorded_at") and x.get("graded_at")
           and x["recorded_at"]<x["graded_at"]]
    ordered=sorted(valid,key=lambda x:(x["graded_at"],x["id"]))
    train=[]
    for x in ordered:
        train.append(x)
        if len(train)>=MIN_TRAIN and len({a["day"] for a in train})>=MIN_DAYS:
            break
    out={"status":"INSUFFICIENT_TRAINING","training_games":len(train),"holdout_games":0}
    if len(train)<MIN_TRAIN or len({a["day"] for a in train})<MIN_DAYS:
        return out
    cutoff=train[-1]["graded_at"]
    # Freeze the earliest eligible capture prefix (including pending and
    # tied games), not a growing prefix of graded successes. Its endpoint is
    # determined only by capture order and calendar coverage. Once fixed,
    # later observations cannot turn a failed validation into a pass.
    later=sorted((x for x in samples if x.get("recorded_at") and x["recorded_at"]>cutoff),
                 key=lambda x:(x["recorded_at"],x["id"]))
    holdout=[]
    for x in later:
        holdout.append(x)
        if len(holdout)>=MIN_HOLDOUT and len({a["day"] for a in holdout})>=MIN_DAYS:
            break
    candidate=min(candidate_indices,key=lambda i:(mean_loss(train,i),i))
    out.update({candidate_key:candidate_values[candidate],"training_cutoff":cutoff.isoformat(),
                "holdout_games":len(holdout),"holdout_days":len({x["day"] for x in holdout}),
                "holdout_graded":sum(bool(x.get("graded_at")) for x in holdout)})
    if not all(mean_loss(train,candidate)<mean_loss(train,j) for j in comparators):
        return {**out,"status":"NO_TRAINING_ADVANTAGE"}
    if len(holdout)<MIN_HOLDOUT or out["holdout_days"]<MIN_DAYS:
        return {**out,"status":"AWAITING_HOLDOUT"}
    out["holdout_end"]=holdout[-1]["recorded_at"].isoformat()
    if any(not x.get("graded_at") for x in holdout):
        return {**out,"status":"AWAITING_FIXED_HOLDOUT_RESULTS"}
    holdout=[x for x in holdout if x.get("loss") is not None]
    if len(holdout)<MIN_HOLDOUT or len({x["day"] for x in holdout})<MIN_DAYS:
        return {**out,"status":"FIXED_HOLDOUT_INSUFFICIENT_DECIDED_GAMES"}
    errors={i:mean_loss(holdout,i) for i in (*comparators,candidate)}
    lower={i:bootstrap_lower(holdout,i,candidate) for i in comparators}
    minimum=.002 if market=="h2h" else .15
    passed=all(errors[i]-errors[candidate]>=max(minimum,MIN_RELATIVE_IMPROVEMENT*errors[i])
               and lower[i]>0 for i in comparators)
    return {**out,"status":"READY_FOR_REVIEW" if passed else "HOLDOUT_NOT_CONVINCING",
            "holdout_errors":{"independent":round(errors[0],5),"candidate":round(errors[candidate],5),
                              "market":round(errors[comparators[1]],5)},
            "paired_lower_bound":{"vs_independent":round(lower[0],5),"vs_market":round(lower[comparators[1]],5)},
            **(holdout_summary(holdout,candidate) if holdout_summary else {})}



def projection_stage(row, model, market, actual=None):
    """Compare upstream scoring margin with the margin generated by the draws.

    Missing input provenance is missing evidence, not a zero adjustment.
    Only the frozen simulated-score basis may be compared.
    """
    f=row.get("forecast") or {}
    u=(f.get("underlying_projection") or {}).get("margin")
    if (row.get("draws")!=100000 or f.get("basis")!="simulated-score-v1"
            or not all(number(v) for v in (u,model,market,f.get("margin")))
            or abs(f["margin"]-model)>1e-8):
        return None
    return (u,model,market,actual if number(actual) else None)


def projection_stage_summary(samples):
    data=[s["projection_stage"] for s in samples if s.get("projection_stage") is not None]
    def direction(v,market):
        if abs(v-market)<1e-8: return "neutral"
        if abs(market)<1e-8: return "pickem"
        return "favorite" if (v-market)*market>0 else "underdog"
    def avg(xs):
        return round(sum(xs)/len(xs),5) if xs else None
    counts=collections.Counter()
    for u,m,b,a in data:
        before,after=direction(u,b),direction(m,b)
        counts[before+"_to_"+after]+=1
    favorite=[(u,m,b,a) for u,m,b,a in data if abs(b)>1e-8]
    graded=[(u,m,b,a) for u,m,b,a in data if a is not None]
    return {"status":"DIAGNOSTIC_ONLY_NO_PROMOTION","games":len(data),
            "missing_stage":len(samples)-len(data),"graded_games":len(graded),
            "mean_absolute_draw_shift":avg([abs(m-u) for u,m,b,a in data]),
            "direction_transitions":dict(counts),
            "favorite_games":len(favorite),
            "market_favorite_margin":avg([abs(b) for u,m,b,a in favorite]),
            "input_favorite_margin":avg([u*(1 if b>0 else -1) for u,m,b,a in favorite]),
            "simulated_favorite_margin":avg([m*(1 if b>0 else -1) for u,m,b,a in favorite]),
            "input_margin_mae":avg([abs(u-a) for u,m,b,a in graded]),
            "simulated_margin_mae":avg([abs(m-a) for u,m,b,a in graded]),
            "market_margin_mae":avg([abs(b-a) for u,m,b,a in graded])}

def margin_research(samples):
    # Count picks on each side, including neutral predictions separately.
    # Pushes do not count as winning/losing ATS selections.
    graded=[x for x in samples if x.get("margin_research") is not None]
    variants={}
    for i,k in enumerate(MARGIN_MULTIPLIERS):
        counts=collections.Counter()
        for x in graded:
            model,market,actual=x["margin_research"]
            edge=k*model-market
            if abs(edge)<1e-9:
                counts["neutral_model"]+=1
                continue
            if abs(market)<1e-9:
                counts["pickem"]+=1
            elif edge*market<0:
                counts["underdog"]+=1
            else:
                counts["favorite"]+=1
            if abs(actual-market)<1e-9:
                counts["push"]+=1
            elif edge*(actual-market)>0:
                counts["correct"]+=1
            else:
                counts["incorrect"]+=1
        variants[str(k)]={"mae":round(sum(x["margin_loss"][i] for x in graded)/len(graded),5) if graded else None,
                          "direction_counts":dict(counts)}
    shadow=[{**x,"loss":x.get("margin_loss")} for x in samples]
    return {"status":"RESEARCH_ONLY","variants":variants,
            "market_mae":round(sum(x["margin_loss"][3] for x in graded)/len(graded),5) if graded else None,
            "validation":readiness(shadow,"spreads",MARGIN_MULTIPLIERS,"candidate_margin_multiplier")}


def calibrated_margin(model, market, index):
    scale, weight=MARGIN_CALIBRATION[index]
    return (1-weight)*scale*model+weight*market


def margin_direction_summary(rows, index):
    counts=collections.Counter()
    buckets=collections.defaultdict(list)
    for x in rows:
        model,market,actual=x["margin_research"]
        projected=calibrated_margin(model,market,index)
        edge=projected-market
        if abs(edge)<1e-9:
            counts["neutral_model"]+=1
        else:
            side="pickem" if abs(market)<1e-9 else "underdog" if edge*market<0 else "favorite"
            counts[side]+=1
            if abs(actual-market)<1e-9:
                counts["push"]+=1
            else:
                counts["correct" if edge*(actual-market)>0 else "incorrect"]+=1
        if abs(market)>=1e-9:
            bucket="0-3" if abs(market)<3 else "3-7" if abs(market)<7 else "7-10" if abs(market)<10 else "10+"
            # Orient by market favorite, not home or away. Positive error
            # means the forecast overstates the actual favorite's margin.
            direction=1 if market>0 else -1
            buckets[bucket].append((abs(market),direction*projected,direction*actual))
    def avg(values):
        return round(sum(values)/len(values),5)
    return {"direction_counts":dict(counts),"favorite_buckets":{
        key:{"games":len(values),"market_mean":avg([x[0] for x in values]),
             "projected_mean":avg([x[1] for x in values]),"actual_mean":avg([x[2] for x in values]),
             "signed_error":avg([x[1]-x[2] for x in values])}
        for key,values in sorted(buckets.items())}}


def margin_calibration_research(samples):
    shadow=[]
    for x in samples:
        data=x.get("margin_research")
        loss=None if data is None else [abs(calibrated_margin(data[0],data[1],i)-data[2]) for i in range(len(MARGIN_CALIBRATION))]
        shadow.append({**x,"loss":loss})
    graded=[x for x in shadow if x["loss"] is not None]
    grid=[{"scale":s,"market_weight":w} for s,w in MARGIN_CALIBRATION]
    def holdout_summary(rows,index):
        return {"holdout_direction":{"independent":margin_direction_summary(rows,0),
                                    "candidate":margin_direction_summary(rows,index)}}
    return {"status":"RESEARCH_ONLY","candidates":[{**c,"mae":round(mean_loss(graded,i),5) if graded else None,
               **margin_direction_summary(graded,i)} for i,c in enumerate(grid)],
            "validation":readiness(shadow,"spreads",grid,"candidate_calibration",
                         candidate_indices=tuple(range(1,len(grid)-1)),comparators=(0,len(grid)-1),
                         holdout_summary=holdout_summary)}


def frozen_residual_margin(row, entry):
    """Match the model-only candidate frozen with the actual pregame forecast."""
    c = row.get("margin_residual_shadow") or {}
    f = row.get("forecast") or {}
    captured = stamp(row.get("captured_at"))
    cutoff = stamp(c.get("training_cutoff"))
    recorded = stamp(entry.get("recorded_at"))
    tipoff = stamp(entry.get("tipoff"))
    mode = row.get("mode")
    sport = row.get("sport")
    if (entry.get("market") != "spreads" or row.get("cohort") != "scheduled_primary"
            or not ((sport == "NBA" and mode == "ui-strength") or (sport == "NFL" and mode in ("matchup-lineup", "matchup")))
            or c.get("version") != "team-residual-margin-v1" or c.get("status") != "RESEARCH_ONLY"
            or not row.get("engine_version") or not row.get("group") or f.get("basis") != "simulated-score-v1"
            or c.get("source_group") != row["group"] or c.get("engine_version") != row["engine_version"]
            or c.get("model_version") != row["model_version"] or c.get("source_mode") != mode
            or not captured or not cutoff or not recorded or not tipoff or not cutoff <= captured <= recorded < tipoff
            or stamp(c.get("recorded_at")) != captured or captured != stamp(entry["forecast_at"])
            or str(row.get("game_id")) != entry.get("game_id") or row.get("model_version") != entry.get("model_version")
            or stamp(row.get("starts_at")) != stamp(entry["forecast_start"])
            or not isinstance(c.get("training_games"), int) or c["training_games"] < 30
            or not isinstance(c.get("training_days"), int) or c["training_days"] < 6
            or not number(c.get("margin")) or not number(f.get("margin")) or not number(f.get("total"))
            or c.get("total") != f["total"] or entry["model_value"] != f["margin"]
            or abs(c["margin"] - f["margin"]) > (4 if sport == "NFL" else 6) + 1e-9):
        return None
    return c["margin"]


def residual_margin_validation(samples):
    """Fixed first pregame candidate cohort; never select a candidate on its holdout."""
    acceptable = sorted((s for s in samples if s.get("residual_candidate") is not None and s.get("recorded_at")),
                        key=lambda s: (s["recorded_at"], s["id"]))
    prefix=[]
    for s in acceptable:
        prefix.append(s)
        if len(prefix) >= MIN_HOLDOUT and len({x["day"] for x in prefix}) >= MIN_DAYS:
            break
    days=len({x["day"] for x in prefix})
    graded=[x for x in prefix if x.get("residual_loss") is not None and x.get("graded_at") and x["recorded_at"] < x["graded_at"]]
    out={"version":"team-residual-margin-v1","status":"AWAITING_FIXED_HOLDOUT","holdout_games":len(prefix),
         "holdout_days":days,"holdout_graded":len(graded)}
    if len(prefix)<MIN_HOLDOUT or days<MIN_DAYS:
        return out
    out["holdout_end"]=prefix[-1]["recorded_at"].isoformat()
    if len(graded)!=len(prefix):
        return {**out,"status":"AWAITING_FIXED_HOLDOUT_RESULTS"}
    paired=[{**x,"loss":x["residual_loss"]} for x in graded]
    errors=[mean_loss(paired,i) for i in range(3)]
    lower=[bootstrap_lower(paired,i,1) for i in (0,2)]
    passed=all(errors[i]-errors[1]>=max(.15,MIN_RELATIVE_IMPROVEMENT*errors[i]) and bound>0
               for i,bound in zip((0,2),lower))
    # Reuse the favorite-oriented bucket/direction diagnostic with scale 1.
    independent=[{"margin_research":x["margin_research"]} for x in graded]
    corrected=[{"margin_research":(x["residual_candidate"],x["margin_research"][1],x["margin_research"][2])} for x in graded]
    return {**out,"status":"READY_FOR_MANUAL_REVIEW" if passed else "HOLDOUT_NOT_CONVINCING",
            "holdout_errors":dict(zip(("independent","candidate","market"),[round(x,5) for x in errors])),
            "paired_lower_bound":{"vs_independent":round(lower[0],5),"vs_market":round(lower[1],5)},
            "holdout_direction":{"independent":margin_direction_summary(independent,0),"candidate":margin_direction_summary(corrected,0)}}


def settlement_probability(row, entry):
    """Conditional home-cover/over probabilities at an exact frozen line.
    No normal approximation, no reconstructed histograms, no future inputs.
    """
    f = row["forecast"]
    hist = f.get("settlement_histograms")
    if hist is None:
        return "missing_histogram", None
    if (not isinstance(hist, dict) or hist.get("version") != "settlement-histograms-v1"
            or hist.get("draws") != row["draws"] or row["draws"] != 100000):
        return "invalid_histogram", None
    bins = {}
    for kind in ("margin", "total"):
        raw = hist.get(kind)
        if not isinstance(raw, dict) or not raw:
            return "invalid_histogram", None
        counts = {}
        for k, v in raw.items():
            try:
                x = int(k)
            except (ValueError, TypeError):
                return "invalid_histogram", None
            if (not isinstance(k, str) or str(x) != k or abs(x) > 10000
                    or (kind == "total" and x < 0) or type(v) is not int or v <= 0):
                return "invalid_histogram", None
            counts[x] = v
        if sum(counts.values()) != row["draws"] or abs(sum(x*v for x,v in counts.items())/row["draws"]-f[kind]) > .101:
            return "invalid_histogram", None
        if kind == "margin":
            p = f["probabilities"]
            if any(abs(sum(v for x,v in counts.items() if test(x))/row["draws"]-p[name]) > 1e-8
                   for name,test in (("home",lambda x:x>0),("away",lambda x:x<0),("tie",lambda x:x==0))):
                return "invalid_histogram", None
        bins[kind] = counts
    first, second = entry.get("first_line"), entry.get("second_line")
    line = entry.get("market_value")
    if (not all(number(x) for x in (first,second,line))
            or not all(valid_price(entry.get(x)) for x in ("first_price","second_price"))):
        return "invalid_market", None
    spread = entry["market"] == "spreads"
    if (spread and (first != -second or line != -first)) or (not spread and (first != second or first != line or line <= 0)):
        return "invalid_market", None
    kind = "margin" if spread else "total"
    if entry.get("model_value") != f[kind]:
        return "invalid_market", None
    counts = bins[kind]
    win = sum(v for x,v in counts.items() if x>line)
    lose = sum(v for x,v in counts.items() if x<line)
    if win+lose == 0:
        return "all_simulated_pushes", None
    a,b = (implied(entry[x]) for x in ("first_price","second_price"))
    return "valid", (win/(win+lose), a/(a+b))


def settlement_summary(samples):
    counts = collections.Counter(s.get("settlement_status","missing_forecast") for s in samples)
    graded = [s["settlement_grade"] for s in samples if "settlement_grade" in s]
    def average(values):
        return round(sum(values)/len(values), 6) if values else None
    bins = []
    for i in range(10):
        selected = [g for g in graded if min(9,int(g[0]*10)) == i]
        bins.append({"low":i/10,"high":(i+1)/10,"games":len(selected),
                     "predicted":average([g[0] for g in selected]),"observed":average([g[2] for g in selected])})
    return {"status":"RESEARCH_ONLY","coverage":dict(counts),"decided_games":len(graded),
            "metric":"conditional_brier_excluding_actual_pushes",
            "model_brier":average([(m-y)**2 for m,b,y in graded]),
            "market_no_vig_brier":average([(b-y)**2 for m,b,y in graded]),
            "calibration":bins}


def evaluate(entries, rows):
    by_ref={(r["sport"],r["cohort"],ref(r)):r for r in rows if ref(r) and usable(r)}
    groups=collections.defaultdict(list);seen=set();coverage=collections.Counter()
    for e in sorted(entries,key=lambda e:(stamp(e["forecast_at"]),e["entry_key"])):
        row=by_ref.get((e["sport"],e["cohort"],e["forecast_ref"]))
        # The scheduled engine hash isolates revisions even if the displayed
        # model version stays constant. Interactive uses its verified version.
        signature=str((row or {}).get("engine_version") or e["model_version"])
        group=(e["sport"],e["cohort"],e["model_version"],signature,e["market"],timing(e))
        samples=groups[group]
        fixture=(e["sport"],e["cohort"],e["market"],e["provider_event_id"])
        if fixture in seen:
            coverage["duplicate_fixture"]+=1;continue
        seen.add(fixture)
        sample={"loss":None,"day":stamp(e["tipoff"]).date().isoformat(),
                "id":e["entry_key"],"recorded_at":stamp(e.get("recorded_at")),
                "graded_at":None}
        samples.append(sample)
        if row:
            sample["residual_candidate"]=frozen_residual_margin(row,e)
        if not row:
            coverage["awaiting_grade"]+=1;continue
        if (str(row["game_id"])!=e["game_id"] or row["model_version"]!=e["model_version"]
                or stamp(row["captured_at"])!=stamp(e["forecast_at"])
                or stamp(row["starts_at"])!=stamp(e["forecast_start"])):
            coverage["grade_mismatch"]+=1;continue
        graded=valid_forecast(row)
        if e["market"] in ("spreads","totals"):
            status, probs = settlement_probability(row,e)
            sample["settlement_status"] = status
            if probs is not None:
                if not graded:
                    sample["settlement_status"] = "awaiting_grade"
                else:
                    h,a = row["actual_home"],row["actual_away"]
                    actual = h-a if e["market"] == "spreads" else h+a
                    if actual == e["market_value"]:
                        sample["settlement_status"] = "actual_push"
                    else:
                        sample["settlement_status"] = "graded"
                        sample["settlement_grade"] = (*probs, int(actual>e["market_value"]))
        if e["market"]=="spreads":
            sample["projection_stage"]=projection_stage(row,e["model_value"],e["market_value"],
                row["actual_home"]-row["actual_away"] if graded else None)
        if not graded:
            coverage["awaiting_grade"]+=1;continue
        sample["graded_at"]=stamp(row["graded_at"])
        h,a=row["actual_home"],row["actual_away"]
        if e["market"]=="h2h" and h==a:
            coverage["tie_excluded"]+=1;continue
        actual={"spreads":h-a,"totals":h+a,"h2h":float(h>a)}[e["market"]]
        model,market=e["model_value"],e["market_value"]
        values=[(1-w)*model+w*market for w in WEIGHTS]
        sample["loss"]=[((v-actual)**2 if e["market"]=="h2h" else abs(v-actual)) for v in values]
        if e["market"]=="spreads":
            # Signed home margins; never add the book line to the model's
            # forecast. A multiplier preserves direction and total, but is
            # only a comparison of point forecasts, not a distribution.
            sample["margin_research"]=(model,market,actual)
            sample["margin_loss"]=[abs(k*model-actual) for k in MARGIN_MULTIPLIERS]+[abs(market-actual)]
            if sample.get("residual_candidate") is not None:
                sample["residual_loss"]=[abs(model-actual),abs(sample["residual_candidate"]-actual),abs(market-actual)]
    out=[]
    for (sport,cohort,version,signature,market,period),samples in sorted(groups.items()):
        graded=[x for x in samples if x["loss"] is not None]
        errors={str(w):round(mean_loss(graded,i),5) if graded else None for i,w in enumerate(WEIGHTS)}
        out.append({"sport":sport,"cohort":cohort,"model_version":version,"engine_signature":signature,
                    "market":market,"timing":period,"games":len(graded),"captured":len(samples),
                    "metric":"conditional_brier" if market=="h2h" else "mae",
                    "errors_by_market_weight":errors,"status":"RESEARCH_ONLY",
                    "validation":readiness(samples,market)})
        if market in ("spreads","totals"):
            out[-1]["settlement_probability_research"]=settlement_summary(samples)
        if market=="spreads":
            out[-1]["projection_stage_diagnostic"]=projection_stage_summary(samples)
            out[-1]["margin_scale_research"]=margin_research(samples)
            out[-1]["margin_calibration_research"]=margin_calibration_research(samples)
            out[-1]["team_residual_research"]=residual_margin_validation(samples)
    return {"status":"NO_AUTOMATIC_PROMOTION","entries":len(entries),"coverage":dict(coverage),"groups":out,
            "limits":["First fresh complete pregame market paired with original frozen forecast; up to seven days later. Near-forecast versus later-pregame cohorts never pooled.",
                      "The later-pregame market may have newer information; blends are retrospective comparisons of values frozen before kickoff, not re-simulations.",
                      "Fixed weights 0%, 25%, 50%, 100%; candidate selected on prior grades; minimum 40 training and a fixed earliest 40 later-captured holdout games spanning 10 UTC game dates each; wait for the entire prefix to grade.",
                      "Holdout candidate must beat independent and market-only by at least 3% and minimum error improvement; day-block uncertainty bounds must be positive.",
                      "Margin compression research: fixed independent multipliers 1, 1.5, 2 compared with market margin using the same chronological validation. Favorite/underdog, neutral, push and direction accuracy counts are aggregate diagnostics, not qualification. No target side mix.",
                      "Calibration grid includes margin attenuation and amplification, with or without 50% market assistance; selected by MAE on prior grades only. Fixed holdout direction and favorite-bucket diagnostics are not wagering qualification.",
                      "Frozen team-residual candidate: fixed first 40 paired market observations spanning 10 dates; require improvement over both independent and market-only forecasts; do not skip pending results.",
                      "Settlement probability research: exact frozen 100,000-draw model histograms and complete paired prices only; conditional on non-push, with actual pushes excluded. Legacy captures without histograms are not reconstructed; no raw quotes are published.",
                      "Research readiness only; never change the production model or infer wagering ROI."]}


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

