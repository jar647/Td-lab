"""Grade frozen actual-price research entries, without reconstruction or bets."""
import collections
import datetime as dt
import json
import os
import urllib.parse
from scripts.propline_forward_entries import TABLE,entry_key,load_forecasts,read_pages
from scripts.propline_price_benchmark import SPORT,first_forecasts,market_identity,player_name,summarize,calibration_holdout
from scripts.propline_provider import stamp
from scripts.propline_store import PrivateStore,StoreUnavailable,UTC

GRADES="prop_shop_odds_forward_grades"

def grade_entry(entry,forecast,event,now):
    if not forecast or stamp(forecast.get("capturedAt"))!=stamp(entry["forecast_at"]) or entry_key(forecast)!=entry["entry_key"]:
        return None,"missing_frozen_forecast"
    if not event or str(event.get("provider_event_id"))!=str(entry["provider_event_id"]) or event.get("sport")!=SPORT[entry["sport"]]:
        return None,"missing_history"
    start=stamp(event.get("commence_time"));tip=stamp(entry["tipoff"])
    if not start or not tip or abs((start-tip).total_seconds())>1800 or not now>max(start,tip):
        return None,"invalid_history_time"
    identity=(entry["market"],player_name(entry["player_name"]),entry["side"],entry["line"])
    outcomes=[g for g in (event.get("grades") or []) if market_identity(g,event["sport"])==identity and
              g.get("grade") in ("won","lost","push","void") and stamp(g.get("resolved_at")) and max(start,tip)<=stamp(g["resolved_at"])<=now]
    grades={g["grade"] for g in outcomes}
    if len(grades)!=1:return None,"missing_or_ambiguous_grade"
    grade=next(iter(grades))
    expected={"won":"win","lost":"loss","push":"push"}.get(grade)
    if not expected or (forecast.get("outcome") or {}).get("status")!=expected:
        return None,"grade_disagreement_or_void"
    return {"entry_key":entry["entry_key"],"grade":grade,"resolved_at":max(stamp(g["resolved_at"]) for g in outcomes).isoformat()},"verified"


def metric_row(entry,grade):
    price=entry["american_odds"];gain=price/100 if price>0 else 100/-price
    p,push=entry["win_probability"],entry["push_probability"]
    return {"game":entry["game_id"],"sport":entry["sport"],"version":entry["model_version"],"score":entry["matchup_score"],
            "ev":p*gain-(1-p-push),"profit":gain if grade["grade"]=="won" else -1 if grade["grade"]=="lost" else 0,
            "grade":grade["grade"],"p":p/(1-push) if push<1 else None,"break_even":1/(1+gain),
            "kickoff":entry["tipoff"],"captured":entry["forecast_at"],"resolved":grade["resolved_at"]}


def entry_summary(rows):
    result=summarize(rows)
    result["entry_price_roi"]=result.pop("closing_price_roi")
    return result


def report(entries,receipts):
    grades={g["entry_key"]:g for g in receipts};groups=collections.defaultdict(list)
    totals=collections.Counter()
    for entry in entries:
        k=entry["sport"],entry["model_version"];totals[k]+=1
        grade=grades.get(entry["entry_key"])
        if grade:groups[k].append(metric_row(entry,grade))
    out=[]
    for (sport,version),n in sorted(totals.items()):
        rows=groups[sport,version]
        holdout=calibration_holdout(rows)
        for key in ("raw_screen","calibrated_screen"):
            if key in holdout:holdout[key]["entry_price_roi"]=holdout[key].pop("closing_price_roi")
        out.append({"sport":sport,"model":version,"captured":n,"graded":len(rows),"matched_baseline":entry_summary(rows),
                    "positive_raw_estimated_ev":entry_summary([r for r in rows if r["ev"]>0]),"calibration_holdout":holdout})
    return {"status":"PROSPECTIVE_RESEARCH_ONLY_NO_PROMOTION","groups":out,
            "limits":["First actual observed matched quote, not a placed bet or guaranteed executable price.",
                      "Provider grade must agree with frozen app result; unresolved and void rows remain excluded.",
                      "Multiple selections per game are dependent. No automatic ranking change."]}


def grade(store,rows,now=None):
    now=now or dt.datetime.now(UTC);by_key={entry_key(r):r for r in first_forecasts(rows) if r.get("gameId")}
    entries=list(read_pages(store,TABLE,{"select":"*","order":"entry_key.asc"},limit=200))
    receipts=list(read_pages(store,GRADES,{"select":"entry_key,grade,resolved_at","order":"entry_key.asc"},limit=500))
    known={g["entry_key"] for g in receipts};needed=collections.defaultdict(list);counts=collections.Counter()
    for e in entries:
        if e["entry_key"] not in known and stamp(e["tipoff"])<now:
            needed[SPORT[e["sport"]],e["provider_event_id"]].append(e)
    new=[]
    for (sport,event_id),group in needed.items():
        query=urllib.parse.urlencode({"select":"sport,provider_event_id,commence_time,grades","sport":"eq."+sport,"provider_event_id":"eq."+event_id})
        r=store._request("prop_shop_odds_history_events?"+query)
        if not isinstance(r,list) or len(r)>1:raise StoreUnavailable("Invalid settlement response")
        event=r[0] if r else None
        for e in group:
            g,reason=grade_entry(e,by_key.get(e["entry_key"]),event,now);counts[reason]+=1
            if g:new.append(g)
    for i in range(0,len(new),100):
        batch=new[i:i+100]
        result=store._request(GRADES+"?on_conflict=entry_key&select=entry_key,grade,resolved_at",batch,ignore_duplicates=True)
        if not isinstance(result,list) or not {r.get("entry_key") for r in result}<={r["entry_key"] for r in batch}:
            raise StoreUnavailable("Invalid forward settlement receipt")
        counts["new_grades"]+=len(result);receipts.extend(result)
    return {"counts":dict(counts),**report(entries,receipts)}


def main():
    store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
    rows,_=load_forecasts()
    print("PRIVATE_FORWARD_GRADE_SUMMARY:",json.dumps(grade(store,rows),allow_nan=False,separators=(",",":")))

if __name__=="__main__":
    try:main()
    except StoreUnavailable as exc:raise SystemExit(str(exc)) from None
