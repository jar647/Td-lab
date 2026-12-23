"""Grade frozen actual-price research entries, without reconstruction or bets."""
import collections
import datetime as dt
import json
import os
import urllib.parse
from scripts.propline_forward_entries import TABLE,entry_key,load_forecasts,read_pages
from scripts.propline_price_benchmark import SPORT,first_forecasts,market_identity,player_name,summarize,calibration_holdout
from scripts.propline_provider import stamp,valid_price
from scripts.propline_store import PrivateStore,StoreUnavailable,UTC

GRADES="prop_shop_odds_forward_grades"

def grade_entry(entry,forecast,event,now):
    shadow=str(entry.get("model_version") or "").startswith("shadow-mainline-")
    if not shadow and (not forecast or stamp(forecast.get("capturedAt"))!=stamp(entry["forecast_at"]) or entry_key(forecast)!=entry["entry_key"]):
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
    if not expected or (not shadow and (forecast.get("outcome") or {}).get("status")!=expected):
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


def price_clv(entry,event):
    """Same provider event, player, market, side, threshold and line type.
    Positive implied-probability movement means the entry price beat the close.
    This is a quoted-price diagnostic, not a no-vig edge or executed wager.
    """
    if not event or str(event.get("provider_event_id"))!=str(entry["provider_event_id"]) or event.get("sport")!=SPORT[entry["sport"]]:
        return None,"missing_close_history"
    start,tip,observed=map(stamp,(event.get("commence_time"),entry.get("tipoff"),entry.get("observed_at")))
    if not all((start,tip,observed)) or abs((start-tip).total_seconds())>1800 or observed>=min(start,tip) or not valid_price(entry.get("american_odds")):
        return None,"invalid_close_time_or_price"
    cutoff=min(start,tip)
    identity=(entry["market"],player_name(entry["player_name"]),entry["side"],entry["line"])
    matches=[]
    for q in event.get("closing") or []:
        if (q.get("market")!=entry["provider_market"] or q.get("line_type")!=entry["quote_line_type"]
            or market_identity(q,event["sport"])!=identity or q.get("is_stale") is True or not valid_price(q.get("price"))):
            continue
        close=stamp(q.get("closing_at"));seen=stamp(q.get("closing_last_seen_at")) or close
        if close and seen and close<=seen<=cutoff and observed<seen and cutoff-seen<=dt.timedelta(minutes=30):
            matches.append((seen,q["price"]))
    if not matches:return None,"no_fresh_same_contract_close"
    latest=max(seen for seen,_ in matches)
    prices={price for seen,price in matches if seen==latest}
    if len(prices)!=1:return None,"ambiguous_closing_price"
    closing=next(iter(prices));entry_price=entry["american_odds"]
    decimal=lambda price:1+(price/100 if price>0 else 100/-price)
    initial,final=decimal(entry_price),decimal(closing)
    return {"game":entry["game_id"],"implied_delta":1/final-1/initial,"decimal_clv":initial/final-1,
            "raw_ev":entry["win_probability"]*(initial-1)-(1-entry["win_probability"]-entry["push_probability"])},"paired"


def clv_summary(rows):
    n=len(rows);games=collections.defaultdict(list)
    for row in rows:games[row["game"]].append(row["implied_delta"])
    return {"paired":n,"games":len(games),"beat_close":sum(r["implied_delta"]>1e-12 for r in rows),
            "equal_close":sum(abs(r["implied_delta"])<=1e-12 for r in rows),
            "worse_close":sum(r["implied_delta"]< -1e-12 for r in rows),
            "mean_implied_delta_pp":round(100*sum(r["implied_delta"] for r in rows)/n,4) if n else None,
            "game_weighted_implied_delta_pp":round(100*sum(sum(v)/len(v) for v in games.values())/len(games),4) if games else None,
            "mean_decimal_clv":round(sum(r["decimal_clv"] for r in rows)/n,5) if n else None}


def collect_clv(store,entries,now):
    groups=collections.defaultdict(list);pairs={};counts=collections.Counter()
    for e in entries:
        if stamp(e["tipoff"]) and stamp(e["tipoff"])<now:
            groups[SPORT[e["sport"]],e["provider_event_id"]].append(e)
    for (sport,event_id),group in groups.items():
        query=urllib.parse.urlencode({"select":"sport,provider_event_id,commence_time,closing","sport":"eq."+sport,"provider_event_id":"eq."+event_id})
        try:
            rows=store._request("prop_shop_odds_history_events?"+query)
            if not isinstance(rows,list) or len(rows)>1:raise StoreUnavailable("Invalid closing history response")
        except StoreUnavailable:
            counts["closing_history_unavailable"]+=len(group)
            continue
        event=rows[0] if rows else None
        for entry in group:
            pair,reason=price_clv(entry,event);counts[reason]+=1
            if pair:pairs[entry["entry_key"]]=pair
    return pairs,dict(counts)


def report(entries,receipts,clv_pairs=None):
    clv_pairs=clv_pairs or {};price_groups=collections.defaultdict(list);
    grades={g["entry_key"]:g for g in receipts};groups=collections.defaultdict(list)
    totals=collections.Counter()
    for entry in entries:
        k=entry["sport"],entry["model_version"];totals[k]+=1
        if entry["entry_key"] in clv_pairs:price_groups[k].append(clv_pairs[entry["entry_key"]])
        grade=grades.get(entry["entry_key"])
        if grade:groups[k].append(metric_row(entry,grade))
    out=[]
    for (sport,version),n in sorted(totals.items()):
        rows=groups[sport,version]
        holdout=calibration_holdout(rows)
        for key in ("raw_screen","calibrated_screen"):
            if key in holdout:holdout[key]["entry_price_roi"]=holdout[key].pop("closing_price_roi")
        out.append({"sport":sport,"model":version,"captured":n,"graded":len(rows),"matched_baseline":entry_summary(rows),
                    "positive_raw_estimated_ev":entry_summary([r for r in rows if r["ev"]>0]),"calibration_holdout":holdout,
                    "closing_line_value":{"matched_baseline":clv_summary(price_groups[sport,version]),
                    "positive_raw_estimated_ev":clv_summary([r for r in price_groups[sport,version] if r["raw_ev"]>0])}})
    return {"status":"PROSPECTIVE_RESEARCH_ONLY_NO_PROMOTION","groups":out,
            "limits":["First actual observed matched quote, not a placed bet or guaranteed executable price.",
                      "Provider grade must agree with frozen app result; unresolved and void rows remain excluded.",
                      "Closing comparison requires the same offered contract and a later fresh closing quote; unmatched lines are excluded.",
                      "Quoted-price CLV retains bookmaker margin and is not an executed bet or profit estimate.",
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
    pairs,clv_counts=collect_clv(store,entries,now)
    return {"counts":dict(counts),"closing_match_counts":clv_counts,**report(entries,receipts,pairs)}


def main():
    store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
    rows,_=load_forecasts()
    print("PRIVATE_FORWARD_GRADE_SUMMARY:",json.dumps(grade(store,rows),allow_nan=False,separators=(",",":")))

if __name__=="__main__":
    try:main()
    except StoreUnavailable as exc:raise SystemExit(str(exc)) from None
