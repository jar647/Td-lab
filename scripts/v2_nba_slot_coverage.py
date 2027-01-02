"""Aggregate all-market coverage of a verified private NBA slot.

Coverage is not settlement equivalence, model accuracy or actionable EV.
No prices, names, event IDs, timestamps or contract identifiers are returned.
"""
from collections import defaultdict
from datetime import timedelta

from scripts.nba_crossbook_capture import normalize
from scripts.nba_crossbook_coverage_probe import stamp, BOOKS
from scripts.v2_market_contracts import synchronized_books,quote_interval
from scripts.v2_game_pairs import normalize as normalize_game_pairs
from scripts.v2_nba_prop_markets import CORE_PROP_MARKETS, SUPPORTED_NBA_MARKETS
from scripts.v2_nba_expanded_capture import bind_archive

MAX_AGE=timedelta(minutes=5)
MAX_SKEW=timedelta(minutes=2)
MIN_PEERS=3

def coverage(board,archive,now):
    """Use verified archive pairs plus core pairs from the exact same snapshot."""
    captured=stamp(archive["captured_at"])
    capture_id=archive["capture_id"]
    expanded=bind_archive(board,captured,capture_id,archive,now)
    core,_=normalize(board,captured,capture_id,prop_markets=CORE_PROP_MARKETS)
    report={m:{"fresh_pairs":0,"pairs_per_book":{b:0 for b in BOOKS},
               "hardrock_contracts":0,"exact_three_peer_contracts":0,
               "synchronized_contracts":0,"insufficient_peers":0,
               "incompatible_or_ambiguous":0} for m in SUPPORTED_NBA_MARKETS}
    groups=defaultdict(dict)
    def record(key,m,b,first,last):
        if b in groups[key]:
            raise ValueError("Ambiguous coverage pair")
        groups[key][b]=(first,last)
        report[m]["fresh_pairs"]+=1
        report[m]["pairs_per_book"][b]+=1
    for row in (*core,*expanded):
        first,last=sorted((stamp(row["over_seen_at"]),stamp(row["under_seen_at"])))
        if not (captured-MAX_AGE<=first<=last<=captured and last-first<=MAX_SKEW):
            continue
        line=row["line"]
        if not 0<=line<1000 or line*2!=int(line*2):
            continue
        m,b=row["market"],row["book"]
        key=(row["event_id"],row["tipoff"],m,row["player_id"],line)
        record(key,m,b,first,last)
    # Game lines are normalized from the same source-digest-bound raw board.
    # Coverage is not evidence of equivalent cash/void settlement. Count one
    # two-sided pair per book, using the home side (or Over for totals) as
    # canonical, so opposite sides do not double the count.
    game_board=[e for e in board if (tip:=stamp(e.get("commence_time")))
                and captured+timedelta(minutes=2)<tip<=captured+timedelta(hours=24)]
    home={str(e["id"]):e.get("home_team") for e in game_board}
    for q in normalize_game_pairs(game_board,captured,"coverage-only-unverified"):
        c=q.contract
        if c.side!=("Over" if c.market=="totals" else home.get(c.event)):continue
        line=c.line
        if line is not None and (not line.is_finite() or abs(line)>1000 or line*2!=int(line*2)):continue
        first,last=quote_interval(q)
        if not (captured-MAX_AGE<=first<=last<=captured and last-first<=MAX_SKEW):continue
        record((c.event,q.start.isoformat(),c.market,c.participant,line),c.market,q.book,first,last)
    for (_,_,m,_,_),books in groups.items():
        if "hardrock" not in books:
            continue
        stats=report[m]
        stats["hardrock_contracts"]+=1
        peers={b:window for b,window in books.items() if b!="hardrock"}
        if len(peers)<MIN_PEERS:
            stats["insufficient_peers"]+=1
            continue
        stats["exact_three_peer_contracts"]+=1
        try:
            synchronized_books(books["hardrock"],peers,MAX_SKEW,MIN_PEERS)
        except ValueError:
            stats["incompatible_or_ambiguous"]+=1
            continue
        stats["synchronized_contracts"]+=1
    return {"status":"PRIVATE_COVERAGE_ONLY","markets":report,"provider_requests":0,
            "db_requests":0,"settlement_verified":False,"promotion":False,"plays":[]}
