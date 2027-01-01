"""One private NBA pregame main-pair receipt. No public quotes or live decisions."""
import collections
import datetime as dt
import json
import os
import re
import uuid
from scripts.nba_crossbook_coverage_probe import BOOKS, MARKETS, SPORT, UTC, stamp, good_price, good_point

from scripts.v2_nba_prop_markets import selected_prop_markets

MAX_AGE = 900
MAX_SKEW = 120
MAX_PAYLOAD = 900000
TABLE = "prop_shop_nba_crossbook_pairs"

def normalize(data, captured, capture_id, *, prop_markets=MARKETS):
    selected=selected_prop_markets(prop_markets)
    if not isinstance(data,list) or captured.tzinfo is None:
        raise ValueError("Invalid NBA board")
    candidates = collections.defaultdict(lambda: collections.defaultdict(set))
    rejected = collections.Counter()
    for e in data:
        if e.get("sport_key") != SPORT:
            continue
        event = str(e.get("id",""))
        tip = stamp(e.get("commence_time"))
        if not event.isdigit() or not tip or not captured+dt.timedelta(minutes=2)<tip<=captured+dt.timedelta(hours=24):
            continue
        for b in e.get("bookmakers",[]):
            book = b.get("key")
            if book not in BOOKS:
                continue
            for m in b.get("markets",[]):
                market=m.get("key")
                updated=stamp(m.get("last_update"))
                if market not in selected or m.get("period") or m.get("team") or m.get("suspended_at") or m.get("is_stale") is True:
                    continue
                if not updated or not 0 <= (captured-updated).total_seconds() <= MAX_AGE:
                    rejected["market_timestamp"]+=1
                    continue
                for o in m.get("outcomes",[]):
                    # Use current explicit outcome/market main labels only. If
                    # both exist and disagree, fail closed.
                    oflag, mflag = o.get("line_type"),m.get("line_type")
                    if (oflag or mflag)!="main" or (oflag and mflag and oflag!=mflag):
                        continue
                    if o.get("suspended_at") or o.get("is_stale") is True:
                        continue
                    pid=o.get("player_id")
                    if not isinstance(pid,str) or not re.fullmatch(r"nba:\d+",pid):
                        rejected["missing_provider_player_id"]+=1
                        continue
                    side=str(o.get("name","")).lower()
                    price,line=o.get("price"),o.get("point")
                    seen=stamp(o.get("last_seen_at"))
                    if side not in ("over","under") or not good_price(price) or not good_point(line):
                        rejected["invalid_side"]+=1
                        continue
                    if not seen or seen<updated or not 0 <= (captured-seen).total_seconds() <= MAX_AGE:
                        rejected["not_confirmed_current"]+=1
                        continue
                    candidates[(event,tip.isoformat(),book,market,pid)][side].add((line,price,seen.isoformat()))
    rows=[]
    for (event,tip,book,market,pid),sides in candidates.items():
        if len(sides["over"])!=1 or len(sides["under"])!=1:
            rejected["missing_or_ambiguous_pair"]+=1
            continue
        ol,op,os=next(iter(sides["over"]));ul,up,us=next(iter(sides["under"]))
        if ol!=ul or abs((stamp(os)-stamp(us)).total_seconds())>MAX_SKEW:
            rejected["line_or_time_mismatch"]+=1
            continue
        rows.append({"capture_id":capture_id,"event_id":event,"tipoff":tip,"book":book,
                     "market":market,"player_id":pid,"line":ol,"over_price":op,"under_price":up,
                     "over_seen_at":os,"under_seen_at":us,"captured_at":captured.isoformat()})
    return rows,dict(rejected)

def summary(rows):
    counts=collections.Counter(r["book"] for r in rows)
    overlaps=collections.defaultdict(set)
    for r in rows:
        overlaps[(r["event_id"],r["tipoff"],r["market"],r["player_id"],r["line"])].add(r["book"])
    return {"pairs":len(rows),"games":len({r["event_id"] for r in rows}),
            "pairs_per_book":dict(counts),
            "contracts_target_plus_two_in_capture":sum("hardrock" in b and len(b)>=3 for b in overlaps.values())}

def run(store, api, clock):
    data=api.get("/sports/"+SPORT+"/odds",bookmakers=",".join(BOOKS),
                 markets=",".join(MARKETS),max_age=MAX_AGE)
    return persist_core(store,data,clock(),str(uuid.uuid4()),provider_requests=api.calls)

def persist_core(store,data,captured,receipt,*,provider_requests):
    """Archive the legacy core pairs from a supplied board without another pull."""
    rows, rejected=normalize(data,captured,receipt)
    out={"status":"NO_CONFIRMED_PAIRS","provider_requests":provider_requests,"rejected":rejected,**summary(rows)}
    if not rows:
        return out
    # One atomic POST: no partially published capture. Refuse oversized
    # receipts rather than exceed the explicit pilot storage bound.
    if len(json.dumps(rows,separators=(",",":")).encode())>MAX_PAYLOAD:
        return {**out,"status":"CAPTURE_TOO_LARGE_NOT_STORED"}
    store._request(TABLE,rows)
    # Server independently timestamps insertion. Verify count using only IDs;
    # no raw quote data enters the workflow logs.
    saved=store._request(TABLE+"?select=capture_id&capture_id=eq."+receipt+"&limit="+str(len(rows)+1))
    # PostgREST may impose a 1000-row max; request pages instead when needed.
    if not isinstance(saved,list):
        raise ValueError("Capture verification failed")
    n=len(saved)
    while n<len(rows):
        page=store._request(TABLE+"?select=capture_id&capture_id=eq."+receipt+
                            "&order=event_id.asc,book.asc,market.asc,player_id.asc&limit=500&offset="+str(n))
        if not isinstance(page,list) or not page:
            raise ValueError("Capture verification failed")
        n+=len(page)
    if n!=len(rows):
        raise ValueError("Capture verification failed")
    return {**out,"status":"PRIVATE_CAPTURE_VERIFIED","saved_pairs":n}

def main():
    from scripts.propline_history import HistoryAPI
    from scripts.propline_provider import ProviderUnavailable, reserve_reached
    from scripts.propline_store import PrivateStore, StoreUnavailable
    clock=lambda:dt.datetime.now(UTC)
    api=None
    try:
        store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
        with store.writer_lease(180) as renew:
            if not renew:
                out={"status":"WRITER_BUSY","provider_requests":0}
            else:
                boards,states=store.metadata()
                now=clock()
                cooldown=any(s.get("status")=="rate_limited" and stamp(s.get("next_due_at"))
                             and stamp(s["next_due_at"])>now for s in states.values())
                if not boards or cooldown or any(reserve_reached(b.get("quota") or {},now) for b in boards.values()):
                    out={"status":"CACHED_QUOTA_OR_COOLDOWN_HOLD","provider_requests":0}
                else:
                    api=HistoryAPI(os.environ.get("PROPLINE_API_KEY"),1,renew=renew,retries=0)
                    out=run(store,api,clock)
        print("NBA_PRIVATE_CAPTURE:",json.dumps(out,allow_nan=False,separators=(",",":")))
    except (ProviderUnavailable,StoreUnavailable,ValueError,TypeError,KeyError,AttributeError):
        print("NBA_PRIVATE_CAPTURE:",json.dumps({"status":"CAPTURE_UNAVAILABLE","provider_requests":api.calls if api else 0}))
        raise SystemExit(1) from None

if __name__=="__main__":
    main()
