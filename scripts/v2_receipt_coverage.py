"""Measure structural V2 coverage; never assert settlement equivalence or emit picks."""
from collections import Counter, defaultdict
from datetime import timedelta
from scripts.v2_market_contracts import synchronized_books
from scripts.nba_crossbook_coverage_probe import BOOKS, MARKETS, stamp, good_price, good_point

def audit(rows):
    groups=defaultdict(lambda:defaultdict(set))
    rejected=Counter()
    for r in rows:
        captured,start,over,under=(stamp(r.get(k)) for k in ("captured_at","tipoff","over_seen_at","under_seen_at"))
        if not all((captured,start,over,under)) or not (max(over,under)<=captured<start):
            rejected["invalid_time"]+=1
            continue
        if captured-min(over,under)>timedelta(minutes=5) or abs(over-under)>timedelta(minutes=2):
            rejected["stale_or_skewed"]+=1
            continue
        if r.get("book") not in BOOKS or r.get("market") not in MARKETS or not all(r.get(k) for k in ("capture_id","event_id","player_id")) or not good_point(r.get("line")) or not all(good_price(r.get(k)) for k in ("over_price","under_price")):
            rejected["invalid_contract"]+=1
            continue
        key=tuple(r[k] for k in ("capture_id","captured_at","event_id","tipoff","market","player_id","line"))
        groups[key][r["book"]].add((min(over,under),max(over,under),r['over_price'],r['under_price']))
    targets=[books for books in groups.values() if "hardrock" in books]
    synchronized=0
    for books in targets:
        if any(len(v)!=1 for v in books.values()):
            rejected["ambiguous_book"]+=1
            continue
        intervals={b:next(iter(v))[:2] for b,v in books.items()}
        target=intervals.pop("hardrock")
        try:
            synchronized_books(target,intervals,timedelta(minutes=2),3)
        except ValueError:
            continue
        synchronized+=1
    return {"rows":len(rows),"target_contracts":len(targets),
            "target_plus_three_structural":sum(len(b)>=4 for b in targets),
            "target_plus_three_synchronized":synchronized,
            "rejected":dict(rejected),"settlement_verified":False,"signals_emitted":0}
