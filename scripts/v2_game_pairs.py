"""Offline game market pairing; settlement must be verified externally."""
from collections import defaultdict
from datetime import timedelta
from decimal import Decimal
from scripts.propline_provider import stamp, valid_price, finite_number
from scripts.v2_market_contracts import Contract, Quote

BOOKS={"hardrock","draftkings","fanduel","betmgm","pinnacle"}
SPORTS={"basketball_nba":"NBA","football_nfl":"NFL"}

def normalize(events, captured, settlement):
    if captured.utcoffset() is None or not isinstance(settlement,str) or not settlement.strip():
        raise ValueError("Timestamp and verified settlement required")
    groups=defaultdict(lambda: defaultdict(set))
    for e in events:
        sport=SPORTS.get(e.get("sport_key"))
        eid=str(e.get("id") or "")
        start=stamp(e.get("commence_time"))
        home,away=e.get("home_team"),e.get("away_team")
        if not sport or not eid or not start or start<=captured or not all(isinstance(t,str) and t.strip() for t in (home,away)) or home==away:
            continue
        for b in e.get("bookmakers",[]):
            book=b.get("key")
            if book not in BOOKS: continue
            for m in b.get("markets",[]):
                code=m.get("key")
                updated=stamp(m.get("last_update"))
                if code not in ("h2h","spreads","totals") or m.get("period") or m.get("team") or m.get("suspended_at") or m.get("is_stale") or not updated:
                    continue
                for o in m.get("outcomes",[]):
                    flag,mflag=o.get("line_type"),m.get("line_type")
                    if (flag or mflag)!="main" or (flag and mflag and flag!=mflag) or o.get("suspended_at") or o.get("is_stale"): continue
                    side,point,price=o.get("name"),o.get("point"),o.get("price")
                    seen=stamp(o.get("last_seen_at"))
                    if not seen or not captured-timedelta(minutes=5)<=updated<=seen<=captured or not valid_price(price): continue
                    if side not in (("Over","Under") if code=="totals" else (home,away)): continue
                    if code=="h2h":
                        if point is not None: continue
                        line=None
                    else:
                        if not finite_number(point) or (code=="totals" and point<0): continue
                        line=Decimal(str(point))
                    groups[(sport,eid,start,home,away,book,code)][side].add((line,price,seen))
    quotes=[]
    for (sport,eid,start,home,away,book,code),sides in groups.items():
        a,b=("Over","Under") if code=="totals" else (home,away)
        if len(sides[a])!=1 or len(sides[b])!=1: continue
        al,ap,at=next(iter(sides[a])); bl,bp,bt=next(iter(sides[b]))
        if abs(at-bt)>timedelta(minutes=2): continue
        if code=="spreads" and al!=-bl: continue
        if code=="totals" and al!=bl: continue
        for side,line,price,opposite in ((a,al,ap,bp),(b,bl,bp,ap)):
            participant="game" if code=="totals" else side
            contract=Contract(sport,eid,code,participant,line,"full",settlement,side)
            quotes.append(Quote(contract,book,min(at,bt),start,price,opposite,True,max(at,bt)))
    return quotes
