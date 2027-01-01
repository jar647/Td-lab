"""Adapter for existing private NBA pair receipts, not raw provider quotes.
Settlement equivalence must be independently verified before use.
"""
from decimal import Decimal
from scripts.v2_market_contracts import Contract, Quote, compare, aware
from scripts.nba_crossbook_coverage_probe import BOOKS, MARKETS, stamp, good_price, good_point

from scripts.v2_nba_prop_markets import selected_prop_markets

def normalize_pairs(rows, now, verified_settlement, *, prop_markets=MARKETS):
    selected=selected_prop_markets(prop_markets)
    rows=list(rows)
    if not aware(now) or not isinstance(verified_settlement,str) or not verified_settlement.strip():
        raise ValueError("Settlement equivalence not verified")
    receipts={r.get("capture_id") for r in rows}
    if len(receipts)!=1 or not all(isinstance(r,str) and r.strip() for r in receipts):
        raise ValueError("Exactly one identified capture receipt required")
    captures={stamp(r.get('captured_at')) for r in rows}
    if len(captures)!=1 or None in captures:
        return []
    quotes=[]
    for r in rows:
        book,market=r.get("book"),r.get("market")
        if book not in BOOKS or market not in selected:
            continue
        event,pid=r.get("event_id"),r.get("player_id")
        start,captured=stamp(r.get("tipoff")),stamp(r.get("captured_at"))
        over,under=stamp(r.get("over_seen_at")),stamp(r.get("under_seen_at"))
        line,op,up=r.get("line"),r.get("over_price"),r.get("under_price")
        if not (isinstance(event,str) and event.isdigit() and isinstance(pid,str)
                and pid.startswith("nba:") and pid[4:].isdigit()
                and start and captured and over and under
                and max(over,under)<=captured<=now<start
                and abs((over-under).total_seconds())<=120
                and good_point(line) and good_price(op) and good_price(up)):
            continue
        for side,price,opposite in (("over",op,up),("under",up,op)):
            contract=Contract("NBA",event,market,pid,Decimal(str(line)),"full",verified_settlement,side)
            quotes.append(Quote(contract,book,min(over,under),start,price,opposite,True,max(over,under)))
    return quotes

def comparisons(quotes, now):
    """Use only a single capture receipt per call; no cross-receipt filling."""
    groups={}
    for q in quotes:
        groups.setdefault(q.contract,[]).append(q)
    results=[]
    for contract,group in groups.items():
        targets=[q for q in group if q.book=="hardrock"]
        if len(targets)!=1:
            continue
        try:
            result=compare(targets[0],group,now)
        except ValueError:
            continue
        results.append((contract,result))
    return results
