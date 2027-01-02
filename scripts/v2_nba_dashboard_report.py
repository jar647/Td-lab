"""Public-safe aggregate V2 dashboard projection. No writes or network.

Only a trusted operator may publish the output of a real, verified private
pilot. Never serialize the research tickets or the private snapshot.
"""
from datetime import datetime,timezone
from scripts.v2_nba_prop_markets import SUPPORTED_PROP_MARKETS
from scripts.nba_crossbook_coverage_probe import BOOKS
from scripts.v2_market_contracts import aware

SCHEMA="nba-v2-coverage-v1"
COUNTS=("fresh_pairs","hardrock_contracts","exact_three_peer_contracts",
        "synchronized_contracts","insufficient_peers","incompatible_or_ambiguous")


def waiting():
    return {"schema":SCHEMA,"state":"WAITING_FOR_LIVE_PILOT","reported_at":None,
            "markets":None,"promotion":False}


def count(x):
    if type(x) is not int or not 0<=x<=100000:
        raise ValueError("Invalid aggregate")
    return x


def build_report(pilot,*,reported_at):
    """Whitelists only reconciled counts, not raw odds, names or ticket IDs."""
    if (not aware(reported_at) or not isinstance(pilot,dict)
            or pilot.get("status")!="RESEARCH_ONLY"
            or pilot.get("capture_status")!="PRIVATE_EXPANDED_CAPTURE_VERIFIED"
            or pilot.get("promotion") is not False or pilot.get("plays")!=[]
            or pilot.get("provider_requests")!=0 or pilot.get("db_requests")!=0):
        raise ValueError("Verified private pilot required")
    coverage=pilot.get("coverage")
    if (not isinstance(coverage,dict) or coverage.get("status")!="PRIVATE_COVERAGE_ONLY"
            or coverage.get("promotion") is not False or coverage.get("settlement_verified") is not False
            or coverage.get("provider_requests")!=0 or coverage.get("db_requests")!=0
            or coverage.get("plays")!=[]):
        raise ValueError("Coverage not verified")
    markets=coverage.get("markets")
    if not isinstance(markets,dict) or set(markets)!=set(SUPPORTED_PROP_MARKETS):
        raise ValueError("Incomplete market coverage")
    result={}
    for m in SUPPORTED_PROP_MARKETS:
        r=markets[m]
        if not isinstance(r,dict) or set(r)!=set(COUNTS)|{"pairs_per_book"}:
            raise ValueError("Unexpected coverage fields")
        b=r["pairs_per_book"]
        if not isinstance(b,dict) or set(b)!=set(BOOKS):
            raise ValueError("Incomplete book coverage")
        x={k:count(r[k]) for k in COUNTS}
        books={k:count(b[k]) for k in BOOKS}
        if (sum(books.values())!=x["fresh_pairs"] or books["hardrock"]!=x["hardrock_contracts"]
            or x["exact_three_peer_contracts"]+x["insufficient_peers"]!=x["hardrock_contracts"]
            or x["synchronized_contracts"]+x["incompatible_or_ambiguous"]!=x["exact_three_peer_contracts"]):
            raise ValueError("Inconsistent market counts")
        result[m]={**x,"pairs_per_book":books}
    return {"schema":SCHEMA,"state":"COVERAGE_RECORDED",
            "reported_at":reported_at.astimezone(timezone.utc).isoformat(),
            "markets":result,"promotion":False}
