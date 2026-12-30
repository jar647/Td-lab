"""Offline NFL two-sided player props. No API calls or production writes."""
from collections import defaultdict
from datetime import timedelta
from scripts.propline_provider import stamp, valid_price, finite_number

BOOKS={"hardrock","draftkings","fanduel","betmgm","pinnacle"}
MARKETS={"player_pass_yds","player_pass_tds","player_rush_yds","player_reception_yds","player_receptions"}

def normalize(events, captured, capture_id):
    if not capture_id or captured.utcoffset() is None:
        raise ValueError("Identified timestamped capture required")
    pairs=defaultdict(lambda: defaultdict(set))
    for event in events:
        start=stamp(event.get("commence_time"))
        eid=str(event.get("id") or "")
        if event.get("sport_key")!="football_nfl" or not eid or not start or start<=captured:
            continue
        for book in event.get("bookmakers",[]):
            if book.get("key") not in BOOKS:
                continue
            for market in book.get("markets",[]):
                code=market.get("key")
                updated=stamp(market.get("last_update"))
                if code not in MARKETS or market.get("period") or market.get("team") or market.get("suspended_at") or market.get("is_stale") or not updated:
                    continue
                for o in market.get("outcomes",[]):
                    flag,mflag=o.get("line_type"),market.get("line_type")
                    if (flag or mflag)!="main" or (flag and mflag and flag!=mflag) or o.get("suspended_at") or o.get("is_stale"):
                        continue
                    pid=o.get("player_id")
                    side=str(o.get("name","")).lower()
                    seen=stamp(o.get("last_seen_at"))
                    line,price=o.get("point"),o.get("price")
                    if not isinstance(pid,str) or not pid.startswith("nfl:") or not pid[4:].strip() or side not in ("over","under") or not finite_number(line) or line<0 or not valid_price(price):
                        continue
                    if not seen or not captured-timedelta(minutes=5)<=updated<=seen<=captured:
                        continue
                    pairs[(eid,start,book["key"],code,pid)][side].add((line,price,seen))
    rows=[]
    for (eid,start,book,code,pid),sides in pairs.items():
        if len(sides["over"])!=1 or len(sides["under"])!=1:
            continue
        ol,op,ot=next(iter(sides["over"]))
        ul,up,ut=next(iter(sides["under"]))
        if ol!=ul or abs(ot-ut)>timedelta(minutes=2):
            continue
        rows.append(dict(capture_id=capture_id,event_id=eid,tipoff=start.isoformat(),book=book,market=code,player_id=pid,line=ol,over_price=op,under_price=up,over_seen_at=ot.isoformat(),under_seen_at=ut.isoformat(),captured_at=captured.isoformat()))
    return rows
