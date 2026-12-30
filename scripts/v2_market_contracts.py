"""Normalized two-way quotes; adapters must verify provider identity and settlement."""
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from scripts.v2_market_pricing import decimal_odds, market_comparison

@dataclass(frozen=True)
class Contract:
    sport: str
    event: str
    market: str
    participant: str
    line: Decimal | None
    period: str
    settlement: str
    side: str

@dataclass(frozen=True)
class Quote:
    contract: Contract
    book: str
    observed: datetime
    start: datetime
    price: float
    opposite_price: float
    main_line: bool

def aware(t):
    return isinstance(t, datetime) and t.utcoffset() is not None

def compare(target, references, now, max_age=timedelta(minutes=5),
            max_skew=timedelta(minutes=2), min_books=3):
    """Fail closed on ambiguous reference books. No recommendation output."""
    if not aware(now) or max_age <= timedelta(0) or max_skew < timedelta(0) or min_books < 2:
        raise ValueError("Invalid comparison policy")
    c = target.contract
    if (c.sport not in ("NBA", "NFL") or not all((c.event,c.market,c.participant,c.period,c.settlement,c.side))
        or (c.line is not None and (not isinstance(c.line, Decimal) or not c.line.is_finite()))):
        raise ValueError("Invalid contract")
    def valid(q):
        if not (q.contract == c and q.main_line is True and aware(q.observed)
                and aware(q.start) and q.start == target.start
                and now < q.start and timedelta(0) <= now-q.observed <= max_age):
            return False
        try:
            decimal_odds(q.price)
            decimal_odds(q.opposite_price)
        except ValueError:
            return False
        return True
    if target.book != "hardrock" or not valid(target):
        raise ValueError("Invalid target")
    books = {}
    for q in references:
        if (not isinstance(q.book,str) or not q.book or q.book != q.book.strip().lower()
            or q.book not in ("draftkings","fanduel","betmgm","pinnacle") or not valid(q)
            or abs(q.observed-target.observed)>max_skew):
            continue
        if q.book in books and books[q.book] != q:
            raise ValueError("Ambiguous reference book")
        books[q.book] = q
    if len(books)<min_books:
        raise ValueError("Insufficient comparable books")
    return market_comparison(target.price, [(q.price,q.opposite_price) for q in books.values()])
