"""Research adapter for one normalized NFL receipt."""
from decimal import Decimal
from scripts.v2_market_contracts import Contract,Quote,aware
from scripts.v2_nfl_pairs import BOOKS,MARKETS
from scripts.propline_provider import stamp,valid_price,finite_number

def normalize_pairs(rows,now,verified_settlement):
    rows=list(rows)
    if not aware(now) or not isinstance(verified_settlement,str) or not verified_settlement.strip():
        raise ValueError("Verified settlement and timestamp required")
    receipts={r.get("capture_id") for r in rows}
    if len(receipts)!=1 or not all(isinstance(r,str) and r.strip() for r in receipts):
        raise ValueError("Single receipt required")
    captures={stamp(r.get('captured_at')) for r in rows}
    if len(captures)!=1 or None in captures:
        return []
    quotes=[]
    for r in rows:
        book,market=r.get("book"),r.get("market")
        event,pid=r.get("event_id"),r.get("player_id")
        start,captured=stamp(r.get("tipoff")),stamp(r.get("captured_at"))
        over,under=stamp(r.get("over_seen_at")),stamp(r.get("under_seen_at"))
        line,op,up=r.get("line"),r.get("over_price"),r.get("under_price")
        if not (book in BOOKS and market in MARKETS and isinstance(event,str) and event.strip() and isinstance(pid,str) and pid.startswith("nfl:") and pid[4:].strip() and start and captured and over and under and max(over,under)<=captured<=now<start and abs((over-under).total_seconds())<=120 and finite_number(line) and line>=0 and valid_price(op) and valid_price(up)):
            continue
        for side,price,opposite in (("over",op,up),("under",up,op)):
            c=Contract("NFL",event,market,pid,Decimal(str(line)),"full",verified_settlement,side)
            quotes.append(Quote(c,book,min(over,under),start,price,opposite,True,max(over,under)))
    return quotes
