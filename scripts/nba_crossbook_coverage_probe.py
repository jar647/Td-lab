"""Bounded PropLine NBA-only historical coverage probe; aggregate output only.

Provider history row-level line_type describes CURRENT outcomes; it is not
proof of historical main status. Count structurally paired observations
separately from explicit snapshot main flags. Never publish odds or names.
"""
import collections
import datetime as dt
import json
import math
import os
import re

SPORT = "basketball_nba"
BOOKS = ("hardrock", "draftkings", "fanduel", "betmgm", "pinnacle")
MARKETS = ("player_points", "player_rebounds", "player_assists")
UTC = dt.timezone.utc
CAP = 5

def stamp(v):
    try:
        t = dt.datetime.fromisoformat(str(v).replace("Z", "+00:00"))
        return t.astimezone(UTC) if t.tzinfo else None
    except (ValueError, TypeError, OverflowError):
        return None

def good_price(v):
    return type(v) is int and 100 <= abs(v) <= 100000

def good_point(v):
    return type(v) in (int,float) and math.isfinite(v) and v >= 0

def coverage(data):
    if not isinstance(data,dict) or data.get("sport_key") != SPORT:
        raise ValueError("Invalid NBA coverage metadata")
    out = {}
    for b in data.get("bookmakers",[]):
        book = b.get("key")
        if book not in BOOKS:
            continue
        row = {}
        for k in ("history_start","game_lines_start","props_start","latest_event"):
            v = b.get(k)
            if isinstance(v,str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}",v):
                row[k] = v
        if type(b.get("events")) is int and b["events"]>=0:
            row["events"] = b["events"]
        if type(b.get("retired")) is bool:
            row["retired"] = b["retired"]
        out[book] = row
    return out

def sample(scores, now):
    """Three distinct recent final events chosen by kickoff only, no outcomes."""
    if not isinstance(scores,list):
        raise ValueError("Invalid scores response")
    eligible = {}
    for r in scores:
        t = stamp(r.get("commence_time"))
        eid = str(r.get("id",""))
        if eid.isdigit() and r.get("status")=="final" and t and now-dt.timedelta(days=7) < t < now:
            eligible[eid] = t
    rows = sorted(eligible.items(), key=lambda p:(p[1],p[0]))
    if not rows:
        return []
    return [rows[i] for i in sorted({0,len(rows)//2,len(rows)-1})]

def summarize_history(data, kickoff):
    if not isinstance(data,dict):
        raise ValueError("Invalid NBA history")
    if data.get("redacted") is True:
        return {"redacted":True}
    # Sides must share exact provider timestamp, player ID (or normalized
    # name, explicitly diagnostic only), market and line. Do not forward-fill
    # discontinued or stale outcomes or assume current flags existed earlier.
    buckets = collections.defaultdict(lambda:collections.defaultdict(set))
    counts = collections.defaultdict(collections.Counter)
    for b in data.get("bookmakers",[]):
        book = b.get("key")
        if book not in BOOKS:
            continue
        counts[book]["books_present"] = 1
        for m in b.get("markets",[]):
            market = m.get("key")
            if market not in MARKETS or m.get("team") or m.get("period"):
                continue
            for o in m.get("outcomes",[]):
                side = str(o.get("name","")).strip().lower()
                name = str(o.get("description") or "").strip().casefold()
                if side not in ("over","under") or not name:
                    continue
                for s in o.get("snapshots",[]):
                    at = stamp(s.get("recorded_at"))
                    point, price = s.get("point"), s.get("price")
                    if (not at or not kickoff-dt.timedelta(hours=3)<=at<kickoff
                        or not good_point(point) or not good_price(price)):
                        continue
                    counts[book]["pregame_ticks"] += 1
                    if s.get("line_type")=="main":
                        counts[book]["explicit_main_ticks"] += 1
                    key = (book,market,name,point,at)
                    buckets[key][side].add((price,s.get("line_type")=="main"))
    contracts = collections.defaultdict(set)
    main_contracts = collections.defaultdict(set)
    for (book,market,name,point,at), sides in buckets.items():
        if len(sides["over"])!=1 or len(sides["under"])!=1:
            continue
        counts[book]["same_timestamp_pairs"] += 1
        key=(market,name,point)
        contracts[key].add(book)
        if all(next(iter(sides[side]))[1] for side in ("over","under")):
            counts[book]["explicit_main_pairs"] += 1
            main_contracts[key].add(book)
    def overlap(groups):
        return sum("hardrock" in books and len(books)>=3 for books in groups.values())
    # Overlap is across the entire 3-hour window, NOT simultaneous across books.
    # This intentionally establishes coverage only.
    return {"redacted":False, "books":{b:dict(counts[b]) for b in sorted(counts)},
            "same_contract_target_plus_two_any_time":overlap(contracts),
            "explicit_main_contract_target_plus_two_any_time":overlap(main_contracts)}

def audit(api, now):
    meta = coverage(api.get("/coverage/history",sport=SPORT))
    events = sample(api.get("/sports/"+SPORT+"/scores",days_from=7),now)
    output=[]
    for event_id,kickoff in events:
        data=api.get("/sports/"+SPORT+"/events/"+event_id+"/odds/history",
                     bookmakers=",".join(BOOKS),markets=",".join(MARKETS),
                     relative_from="-3h",relative_to="0")
        output.append(summarize_history(data,kickoff))
    return {"status":"COVERAGE_ONLY_NO_PROMOTION","coverage_metadata":meta,
            "sample_events":len(output),"sample":output,"provider_requests":api.calls,
            "strict_historical_main_requires_explicit_snapshot_flag":True,
            "overlap_not_synchronized_across_books":True}

def main():
    # Existing authenticated, capped transport; use existing private quota
    # metadata and no database writes, no raw API logs.
    from scripts.propline_history import HistoryAPI
    from scripts.propline_provider import ProviderUnavailable, reserve_reached
    from scripts.propline_store import PrivateStore, StoreUnavailable
    now = dt.datetime.now(UTC)
    store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
    manifests=store._request("prop_shop_odds_board_manifest?select=quota")
    if not isinstance(manifests,list) or not manifests:
        raise StoreUnavailable("No private quota metadata")
    if any(isinstance(m.get("quota"),dict) and reserve_reached(m["quota"],now) for m in manifests):
        print("NBA_CROSSBOOK_COVERAGE:",json.dumps({"status":"QUOTA_RESERVE","provider_requests":0}))
        return
    api=HistoryAPI(os.environ.get("PROPLINE_API_KEY"),CAP,retries=0)
    try:
        result=audit(api,now)
    except (ProviderUnavailable, ValueError, TypeError, KeyError, AttributeError):
        print("NBA_CROSSBOOK_COVERAGE:",json.dumps({"status":"PROBE_UNAVAILABLE","provider_requests":api.calls}))
        raise SystemExit(1) from None
    print("NBA_CROSSBOOK_COVERAGE:",json.dumps(result,allow_nan=False,separators=(",",":")))

if __name__=="__main__":
    main()
