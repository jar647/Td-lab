"""Compare NBA full-season-to-date box-score baseline with archive-only history.

Private paired quote input; aggregate-only output. Box-score snapshot is
retrospective. Finalized games use kickoff + 12 hours as conservative
availability proxy, not a verified historical ingestion timestamp.
"""
import argparse
from collections import Counter, defaultdict
import json
import math
import unicodedata

from scripts import prop_archive_walk_forward as w

MARKETS={
    "player_points":("PTS",), "player_rebounds":("REB",),
    "player_assists":("AST",), "player_threes":("3PM",),
    "player_steals":("STL",), "player_blocks":("BLK",),
    "player_blocks_steals":("BLK","STL"),
    "player_points_rebounds":("PTS","REB"),
    "player_points_assists":("PTS","AST"),
    "player_rebounds_assists":("REB","AST"),
    "player_points_rebounds_assists":("PTS","REB","AST"),
}

def name_key(name):
    return " ".join("".join(c for c in unicodedata.normalize("NFKD",name.casefold())
                            if not unicodedata.combining(c)).split()) if isinstance(name,str) else ""

def nonnegative(value):
    if isinstance(value,bool) or value is None:
        return None
    try:
        n=float(value)
        return n if math.isfinite(n) and n>=0 else None
    except (ValueError,TypeError):
        return None

def minutes(value):
    if isinstance(value,str) and ":" in value:
        parts=value.split(":")
        if len(parts)==2:
            m,s=map(nonnegative,parts)
            if m is not None and s is not None and s<60:
                return m+s/60
        return None
    return nonnegative(value)

def build_history(box,as_of):
    sources=defaultdict(list)
    ids=defaultdict(set)
    counts=Counter()
    games=defaultdict(list)
    for game in box.get("games",[]):
        if game.get("status")=="STATUS_FINAL" and game.get("season_type")==2 and game.get("id"):
            games[str(game["id"])].append(game)
    for game_id,batch in games.items():
        if len(batch)!=1:
            counts["duplicate_games"]+=len(batch)
            continue
        game=batch[0]
        try:
            start=w.epoch(game["date"])
        except (ValueError,TypeError,KeyError):
            counts["invalid_start"]+=1
            continue
        resolved=start+12*3600
        if resolved>=as_of:
            continue
        counts["regular_season_final_games"]+=1
        players=defaultdict(list)
        for p in game.get("players",[]):
            if p.get("id"):
                players[str(p["id"])].append(p)
        for pid,entries in players.items():
            if len(entries)!=1:
                counts["duplicate_player_game"]+=len(entries)
                continue
            p=entries[0]
            name=name_key(p.get("name"))
            stats=p.get("stats") or {}
            min_played=minutes(stats.get("MIN"))
            if p.get("didNotPlay") is not False or not name or min_played is None or min_played<=0:
                continue
            ids[name].add(pid)
            counts["verified_positive_minute_appearances"]+=1
            for market,fields in MARKETS.items():
                values=[nonnegative(stats.get(k)) for k in fields]
                if any(v is None for v in values):
                    continue
                sources[(name,market)].append(w.Row("basketball_nba","espn:"+game_id,start,
                    market,name,sum(values),resolved,None,None,None,None,None))
    ambiguous={name for name,identity in ids.items() if len(identity)!=1}
    counts["ambiguous_names"]=len(ambiguous)
    return {k:v for k,v in sources.items() if k[0] not in ambiguous},counts

def metrics(rows,labels):
    by_game=defaultdict(list)
    for r in rows:
        by_game[r["game"]].append(r)
    if not rows:
        return None
    def brier(r,label):
        return (r[label]-r["y"])**2
    return {"rows":len(rows),"games":len(by_game),"metrics":{
        label:{"brier":round(sum(brier(r,label) for r in rows)/len(rows),6),
               "game_balanced_brier":round(sum(sum(brier(r,label) for r in g)/len(g) for g in by_game.values())/len(by_game),6)}
        for label in labels}}

def evaluate(raw,box,test_from,as_of):
    rows,rejected=w.parse_rows(raw,as_of)
    official,counts=build_history(box,as_of)
    archive=defaultdict(list)
    for r in rows:
        archive[r.history_key].append(r)
    common,expanded=[],[]
    coverage=Counter()
    for r in rows:
        if r.sport!="basketball_nba" or not r.priced or r.forecast<test_from:
            continue
        coverage["paired_test_rows"]+=1
        if r.actual==r.line:
            coverage["pushes_excluded"]+=1
            continue
        source=official.get((name_key(r.player),r.market),[])
        season=w.historical_prediction(r,source)
        if season is None:
            coverage["season_history_unavailable"]+=1
            continue
        a,b=w.implied(r.over),w.implied(r.under)
        pred={"game":r.game,"market":a/(a+b),"season":season["p"],"y":int(r.actual>r.line),
              "prior_n":season["n"],"market_name":r.market}
        expanded.append(pred)
        prior=w.historical_prediction(r,archive[r.history_key])
        if prior is not None:
            common.append({**pred,"archive":prior["p"],"archive_n":prior["n"]})
    return {"status":"RETROSPECTIVE_DIAGNOSTIC_ONLY","promote":False,
            "box_coverage":dict(counts),"archive_coverage":dict(coverage),"rejected":dict(rejected),
            "season_available":metrics(expanded,("market","season")),
            "same_rows_comparison":metrics(common,("market","archive","season")),
            "average_prior_season_games":round(sum(r["prior_n"] for r in common)/len(common),2) if common else None,
            "average_prior_archive_games":round(sum(r["archive_n"] for r in common)/len(common),2) if common else None,
            "limitations":["Final box scores are currently archived, not timestamped historical imports.",
                "Kickoff + 12h is a conservative proxy for settlement availability.",
                "Actual appearances only, no future averages or roster information used.",
                "Provider name bridges require a unique normalized official player name.",
                "Opening-main status is not confirmed; retrospective probability test only."]}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("archive_jsonl")
    p.add_argument("nba_games_json")
    p.add_argument("--test-from",default=w.DEFAULT_TEST_FROM)
    p.add_argument("--as-of",default=w.DEFAULT_AS_OF)
    args=p.parse_args()
    with open(args.nba_games_json,encoding="utf-8") as f:
        box=json.load(f)
    with open(args.archive_jsonl,encoding="utf-8") as f:
        report=evaluate((json.loads(line) for line in f if line.strip()),box,w.epoch(args.test_from),w.epoch(args.as_of))
    print(json.dumps(report,indent=2,sort_keys=True))

if __name__=="__main__":
    main()
