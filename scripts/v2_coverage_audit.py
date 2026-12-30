"""Read-only coverage probe. Never print prices, names, or raw responses."""
import datetime as dt
import json
import os
from collections import defaultdict
from scripts.propline_provider import MARKETS, GAME_MARKETS, reserve_reached, ProviderUnavailable
from scripts.propline_history import HistoryAPI
from scripts.propline_store import PrivateStore
from scripts.nba_crossbook_coverage_probe import BOOKS

def summarize(sport, data):
    if not isinstance(data,list):
        raise ValueError("Invalid board")
    counts=defaultdict(lambda:defaultdict(int))
    events=0
    for event in data:
        if event.get("sport_key")!=sport:
            continue
        events+=1
        for book in event.get("bookmakers",[]):
            key=book.get("key")
            if key not in BOOKS:
                continue
            for market in book.get("markets",[]):
                code=market.get("key")
                if code not in (*GAME_MARKETS,*MARKETS[sport]) or market.get("period") or market.get("team"):
                    continue
                if market.get("suspended_at") or market.get("is_stale") is True:
                    continue
                counts[key][code]+=sum(1 for o in market.get("outcomes",[]) if not o.get("suspended_at") and o.get("is_stale") is not True)
    return {"events":events,"outcome_counts":{b:dict(m) for b,m in counts.items()}}

def main():
    now=dt.datetime.now(dt.timezone.utc)
    store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
    with store.writer_lease(180) as renew:
        if not renew:
            print("V2_COVERAGE: WRITER_BUSY")
            return
        boards,states=store.metadata()
        if not boards or any(reserve_reached(b.get("quota") or {},now) for b in boards.values()) or any(s.get("status")=="rate_limited" for s in states.values()):
            print("V2_COVERAGE: QUOTA_OR_COOLDOWN_HOLD")
            return
        api=HistoryAPI(os.environ.get("PROPLINE_API_KEY"),2,renew=renew,retries=0)
        report={}
        for sport in MARKETS:
            if reserve_reached(api.quota,now):
                break
            try:
                data=api.get("/sports/"+sport+"/odds",bookmakers=",".join(BOOKS),markets=",".join((*GAME_MARKETS,*MARKETS[sport])),max_age=300)
                report[sport]=summarize(sport,data)
            except (ProviderUnavailable,ValueError,TypeError,KeyError,AttributeError):
                report[sport]={"status":"UNAVAILABLE"}
                break
        print("V2_COVERAGE:",json.dumps({"sports":report,"requests":api.calls},separators=(",",":")))
if __name__=="__main__":
    main()
