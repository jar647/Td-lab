"""Counterfactual closing-price research from immutable pregame forecasts.

No provider calls or raw quote output. A closing quote is not an executed bet;
this audit never estimates CLV without a separately captured entry quote.
"""
import argparse
import collections
import datetime as dt
import json
import math
import os
import re
import unicodedata
import urllib.parse
from pathlib import Path

from scripts.propline_provider import MARKETS, MILESTONE, stamp, valid_price
from scripts.propline_store import PrivateStore, StoreUnavailable, UTC

SPORT = {"NBA": "basketball_nba", "NFL": "football_nfl"}
NFL_NAMES = dict(zip(
    "ARI ATL BAL BUF CAR CHI CIN CLE DAL DEN DET GB HOU IND JAX KC LAC LAR LV MIA MIN NE NO NYG NYJ PHI PIT SEA SF TB TEN WAS".split(),
    ("Arizona Cardinals|Atlanta Falcons|Baltimore Ravens|Buffalo Bills|Carolina Panthers|Chicago Bears|Cincinnati Bengals|Cleveland Browns|Dallas Cowboys|Denver Broncos|Detroit Lions|Green Bay Packers|Houston Texans|Indianapolis Colts|Jacksonville Jaguars|Kansas City Chiefs|Los Angeles Chargers|Los Angeles Rams|Las Vegas Raiders|Miami Dolphins|Minnesota Vikings|New England Patriots|New Orleans Saints|New York Giants|New York Jets|Philadelphia Eagles|Pittsburgh Steelers|Seattle Seahawks|San Francisco 49ers|Tampa Bay Buccaneers|Tennessee Titans|Washington Commanders").split("|")))
THRESHOLD = {"NBA": 80, "NFL": 60}

def number(v):
    return isinstance(v, (float, int)) and not isinstance(v, bool) and math.isfinite(v)

def normalize(text):
    return "".join(c for c in unicodedata.normalize("NFKD", str(text or "")).lower() if c.isascii() and c.isalnum())

def player_name(text):
    if not isinstance(text, str):
        return ""
    return normalize(" ".join(reversed(text.split(","))))

def team_name(text):
    code = str(text or "").upper()
    code = {"JAC":"JAX","LA":"LAR","WSH":"WAS"}.get(code,code)
    text = NFL_NAMES.get(code, text)
    return normalize(str(text or "").lower().replace("los angeles", "la"))

def fixture(row, nba_games):
    if row.get("sport") == "NBA":
        source = nba_games.get(str(row.get("gameId")))
        if not source:
            return None
        return source.get("home"), source.get("away")
    match = re.fullmatch(r"\d{4}_\d{1,2}_([A-Z]{2,3})_([A-Z]{2,3})", str(row.get("gameId")))
    return (match[2], match[1]) if match else None

def candidate_identity(row):
    sport = row.get("sport")
    market = {"passYards":"pass_yds","passTDs":"pass_tds","rushYards":"rush_yds","recYards":"rec_yds","Steals + Blocks":"stocks"}.get(row.get("market"),row.get("market"))
    if sport not in SPORT or market not in MARKETS[SPORT[sport]].values() or market in ("anytime_td","first_td"):
        return None
    line, side = row.get("line"), row.get("side")
    if not number(line) or line <= 0:
        return None
    if side == "at_least" and line == int(line):
        side, line = "over", line-.5
    if side not in ("over","under") or line*2 != int(line*2) or not player_name(row.get("player")):
        return None
    return market, player_name(row["player"]), side, line

def market_identity(q, sport):
    market = MARKETS[sport].get(q.get("market"))
    name = player_name(q.get("player"))
    if not market or not name:
        return None
    side, line = str(q.get("side","")),q.get("line")
    if q.get("line_type") == "milestone":
        match = MILESTONE.fullmatch(side.strip())
        if not match or int(match[1]) <= 0:
            return None
        side, line = "over", int(match[1])-.5
    if side.lower() not in ("over","under") or not number(line) or line <= 0:
        return None
    return market,name,side.lower(),line

def first_forecasts(rows):
    # Use the first timestamped forecast for each model/player/market/side/line;
    # corrections after the final or selecting the most successful repeat cannot
    # improve the historical selection.
    out={}
    for row in rows:
        identity=candidate_identity(row)
        captured,kick=stamp(row.get("capturedAt")),stamp(row.get("startsAt"))
        p,push=row.get("probability"),row.get("pushProbability")
        if push is None and identity and identity[-1] % 1 == .5:
            push=0
        if not identity or not captured or not kick or captured>=kick or not number(p) or not number(push) or not (0<=p<=1 and 0<=push<=1 and p+push<=1) or not row.get("modelVersion") or not row.get("playerId"):
            continue
        key=(row["sport"],str(row.get("gameId")),str(row["playerId"]),identity,row["modelVersion"])
        old=out.get(key)
        if old is None or captured<stamp(old["capturedAt"]):
            out[key]={**row,"pushProbability":push}
    return list(out.values())

def matching_events(row, events, nba_games):
    teams=fixture(row,nba_games)
    start=stamp(row.get("startsAt"))
    if not teams or not start:
        return []
    home,away=map(team_name,teams)
    if not home or not away or home==away:
        return []
    return [e for e in events if e["sport"]==SPORT[row["sport"]] and
            team_name(e.get("home"))==home and team_name(e.get("away"))==away and
            stamp(e.get("commence_time")) and abs((stamp(e["commence_time"])-start).total_seconds())<=1800]

def pair(row,event):
    key=candidate_identity(row)
    captured=stamp(row.get("capturedAt"))
    kickoff=stamp(event.get("commence_time"))
    if not key or not captured or not kickoff or captured>=kickoff:
        return None,"invalid_time_or_selection"
    sport=event["sport"]
    matches=[]
    for q in event.get("closing",[]):
        if market_identity(q,sport)!=key or q.get("is_stale") is True or not valid_price(q.get("price")):
            continue
        close=stamp(q.get("closing_at"))
        seen=stamp(q.get("closing_last_seen_at")) or close
        # The actual observed closing price must be available after the frozen
        # model forecast and close enough to kickoff. Never use an opening
        # price merely because it occurred before the forecast.
        if close and seen and close<=seen<=kickoff and captured<=seen and kickoff-seen<=dt.timedelta(minutes=30):
            matches.append(q)
    if not matches:
        return None,"no_fresh_exact_close"
    def rank(q):
        return {"main":0,"milestone":2}.get(q.get("line_type"),1)
    best=min(map(rank,matches))
    chosen=[q for q in matches if rank(q)==best]
    if len({q["price"] for q in chosen})!=1:
        return None,"ambiguous_price"
    q=chosen[0]
    grade_rows=[g for g in event.get("grades",[]) if market_identity(g,sport)==key and g.get("grade") in ("won","lost","push","void") and stamp(g.get("resolved_at")) and stamp(g["resolved_at"])>=kickoff]
    grades={g["grade"] for g in grade_rows}
    if len(grades)!=1:
        return None,"unverified_grade"
    grade=next(iter(grades))
    expected={"won":"win","lost":"loss","push":"push"}.get(grade)
    if not expected or row.get("outcome",{}).get("status")!=expected:
        return None,"grade_disagreement_or_void"
    raw=q["price"]
    gain=raw/100 if raw>0 else 100/-raw
    p,push=row["probability"],row["pushProbability"]
    model_ev=p*gain-(1-p-push)
    profit=gain if grade=="won" else -1 if grade=="lost" else 0
    return {"game":row["gameId"],"sport":row["sport"],"version":row["modelVersion"],
            "score":row["score"],"ev":model_ev,"profit":profit,"grade":grade,
            "p":p/(1-push) if push<1 else None,"break_even":1/(1+gain),
            "kickoff":kickoff.isoformat(),"captured":captured.isoformat(),
            "resolved":max(stamp(g["resolved_at"]) for g in grade_rows).isoformat()},"paired"

def summarize(rows):
    n=len(rows)
    resolved=[r for r in rows if r["grade"]!="push" and r["p"] is not None]
    return {"selections":n,"games":len({r["game"] for r in rows}),
            "win":sum(r["grade"]=="won" for r in rows),"loss":sum(r["grade"]=="lost" for r in rows),
            "push":sum(r["grade"]=="push" for r in rows),
            "closing_price_roi":round(sum(r["profit"] for r in rows)/n,5) if n else None,
            "mean_model_ev":round(sum(r["ev"] for r in rows)/n,5) if n else None,
            "brier_resolved":round(sum((r["p"]-(r["grade"]=="won"))**2 for r in resolved)/len(resolved),5) if resolved else None,
            "market_brier_resolved":round(sum((r["break_even"]-(r["grade"]=="won"))**2 for r in resolved)/len(resolved),5) if resolved else None}

def calibration_holdout(rows, min_train_games=30, min_test_games=10, min_train_rows=200, min_test_rows=100):
    """Fit a game-balanced reliability correction only on earlier settlements.
    Promotion is deliberately disabled; the result is a diagnostic holdout, not a
    model training artifact or instruction to start ranking wagers by raw EV.
    """
    by_game={}
    for r in rows:
        by_game.setdefault(r["game"],r["kickoff"])
    ordered=sorted(by_game,key=lambda g:(by_game[g],g))
    test_count=max(min_test_games,math.ceil(len(ordered)*.2))
    cut=max(0,len(ordered)-test_count)
    test_ids=set(ordered[cut:])
    raw_test=[r for r in rows if r["game"] in test_ids]
    first_test_capture=min((stamp(r["captured"]) for r in raw_test),default=None)
    train=[r for r in rows if r["game"] not in test_ids and first_test_capture and stamp(r["resolved"])<first_test_capture and r["grade"]!="push" and r["p"] is not None]
    test=[r for r in raw_test if r["grade"]!="push" and r["p"] is not None]
    coverage={"train_games":len({r["game"] for r in train}),"test_games":len({r["game"] for r in test}),"train_resolved":len(train),"test_resolved":len(test)}
    result={"status":"INSUFFICIENT_GAME_COVERAGE","promote":False,**coverage,
            "required":{"train_games":min_train_games,"test_games":min_test_games,"train_resolved":min_train_rows,"test_resolved":min_test_rows}}
    if any(coverage[k]<v for k,v in result["required"].items()):return result
    def pbin(p):return min(9,int(p*10))
    def mean(x):return sum(x)/len(x)
    buckets=collections.defaultdict(lambda:collections.defaultdict(list))
    for r in train:buckets[pbin(r["p"])][r["game"]].append(float(r["grade"]=="won"))
    corrected=[]
    for r in test:
        games=buckets[pbin(r["p"])]
        if len(games)<10:continue
        observed=mean([mean(v) for v in games.values()])
        weight=len(games)/(len(games)+20)
        corrected.append({**r,"calibrated_p":(1-weight)*r["p"]+weight*observed})
    if len(corrected)<min_test_rows or len({r["game"] for r in corrected})<min_test_games:
        return {**result,"status":"INSUFFICIENT_BIN_COVERAGE","corrected_rows":len(corrected)}
    def game_balanced_brier(field):
        groups=collections.defaultdict(list)
        for r in corrected:groups[r["game"]].append((r[field]-(r["grade"]=="won"))**2)
        return round(mean([mean(v) for v in groups.values()]),5)
    return {**result,"status":"HOLDOUT_DIAGNOSTIC_ONLY","corrected_rows":len(corrected),
            "raw_brier_game_balanced":game_balanced_brier("p"),"calibrated_brier_game_balanced":game_balanced_brier("calibrated_p"),
            "raw_screen":summarize([r for r in corrected if r["p"]>r["break_even"]]),
            "calibrated_screen":summarize([r for r in corrected if r["calibrated_p"]>r["break_even"]])}

def benchmark(rows,events,nba_games):
    counts=collections.Counter();paired=[]
    for row in first_forecasts(rows):
        if row.get("eligible") is not True or row.get("reviewRequired") is not False or not number(row.get("score")) or row["score"]<THRESHOLD[row["sport"]]:
            counts["not_qualified"]+=1;continue
        matches=matching_events(row,events,nba_games)
        if len(matches)!=1:
            counts["no_unique_history_event"]+=1;continue
        item,reason=pair(row,matches[0]);counts[reason]+=1
        if item:paired.append(item)
    groups={}
    for row in paired:groups.setdefault((row["sport"],row["version"]),[]).append(row)
    return {"status":"RESEARCH_ONLY","history_events":len(events),"counts":dict(counts),"groups":[
        {"sport":sport,"model":version,"matched_baseline":summarize(group),"positive_estimated_ev":summarize([r for r in group if r["ev"]>0]),"calibration_holdout":calibration_holdout(group)}
        for (sport,version),group in sorted(groups.items())],
        "limits":["Hypothetical closing-price outcome, not executed bets or closing-line value.",
                  "Repeated picks from the same game are dependent; no significance or model promotion inferred.",
                  "No threshold tuning or profit guarantee. No combined parlay prices."]}

def read_events(store,limit):
    metadata=store._request("prop_shop_odds_history_events?select=sport,provider_event_id,home,away,commence_time&order=commence_time.desc&limit="+str(limit))
    if not isinstance(metadata,list):raise StoreUnavailable("Private history metadata unavailable")
    for e in metadata:
        query=urllib.parse.urlencode({"select":"closing,grades","sport":"eq."+e["sport"],"provider_event_id":"eq."+str(e["provider_event_id"])})
        rows=store._request("prop_shop_odds_history_events?"+query)
        if isinstance(rows,list) and len(rows)==1:yield {**e,**rows[0]}

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--max-events",type=int,default=40,choices=range(1,101))
    args=parser.parse_args()
    store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY"))
    rows=[]
    # Retain unique model versions, never silently merge differing models.
    for name in ("full_scale_candidate_learning.json","nba_candidate_learning.json","nfl_candidate_learning.json"):
        data=json.loads((Path("data/recommendations")/name).read_text())
        rows.extend(data.get("rows",[]))
    nba=json.loads(Path("data/nba_games.json").read_text())
    games={str(g["id"]):g for g in nba.get("games",[])}
    report=benchmark(rows,list(read_events(store,args.max_events)),games)
    print("PRIVATE_PRICE_BENCHMARK:",json.dumps(report,allow_nan=False,separators=(",",":")))

if __name__=="__main__":
    try:main()
    except StoreUnavailable as exc:raise SystemExit(str(exc)) from None
