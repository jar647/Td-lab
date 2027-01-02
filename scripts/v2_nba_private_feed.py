"""Private, short-lived UI diagnostics from verified research, never recommendations.

No storage or network. Never serialize this report to a public artifact.
"""
from datetime import timedelta,timezone
from decimal import Decimal
from math import isfinite
from scripts.v2_market_contracts import aware,Quote,quote_interval
from scripts.v2_nba_prop_markets import SUPPORTED_PROP_MARKETS
from scripts.v2_nba_player_crosswalk import provider_name_key
from scripts.v2_settlement_scope import GAME_MARKETS,SettlementScope
from scripts.propline_provider import stamp

SCHEMA="nba-v2-private-research-v1"
MAX_ROWS=40
MAX_TICKETS=20

def iso(t):return t.astimezone(timezone.utc).isoformat()
def empty(reason):
    return {"schema":SCHEMA,"status":"HELD","reason":reason,"evaluated_at":None,
            "expires_at":None,"candidates":[],"tickets":[],"promotion":False,"plays":[]}

def label(x):
    if not isinstance(x,str) or not 1<=len(x)<=100 or x!=x.strip() or any(ord(c)<32 for c in x):
        raise ValueError("Invalid label")
    return x

def number(x,low,high):
    if type(x) not in (int,float) or not isfinite(x) or not low<=x<=high:
        raise ValueError("Invalid probability or price")
    return x

def candidate_row(event,row,now,scope_until,captured_at):
    q=row["target_quote"];c=q.contract
    if (not isinstance(q,Quote) or c.sport!="NBA" or q.book!="hardrock" or q.main_line is not True
            or c.period!="full" or c.market not in (*SUPPORTED_PROP_MARKETS,*GAME_MARKETS)
            or event.get("sport_key")!="basketball_nba" or str(event.get("id"))!=c.event
            or stamp(event.get("commence_time"))!=q.start):
        raise ValueError("Unverified quote identity")
    first,last=quote_interval(q)
    if not first<=last<=captured_at<=now<q.start:
        raise ValueError("Invalid chronology")
    peer_expiry=row["quote_valid_until"]
    if not aware(peer_expiry):
        raise ValueError("Missing comparison expiry")
    expires=min(scope_until,peer_expiry,first+timedelta(minutes=5),q.start,
                captured_at+timedelta(minutes=5))
    if now>=expires:raise ValueError("Expired comparison")
    home,away=map(label,(event["home_team"],event["away_team"]))
    if home==away:raise ValueError("Ambiguous fixture")
    if c.market in SUPPORTED_PROP_MARKETS:
        player=provider_name_key(event,c)
        if not player or c.side not in ("over","under"):raise ValueError("Unverified player")
        selection=label(player.title())+" "+c.side
    elif c.market=="totals":
        if c.participant!="game" or c.side not in ("Over","Under"):raise ValueError("Unverified total")
        selection=c.side
    else:
        if c.participant!=c.side or c.side not in (home,away):raise ValueError("Unverified team")
        selection=c.side
    line=c.line
    if c.market=="h2h":
        if line is not None:raise ValueError("Invalid moneyline")
    elif not isinstance(line,Decimal) or not line.is_finite() or abs(line)>1000 or line*2!=int(line*2):
        raise ValueError("Unverified main line")
    price=number(q.price,-100000,100000)
    if abs(price)<100 or price!=int(price):raise ValueError("Invalid price")
    decision=row["decision"];comp=row["comparison"]
    if decision.get("status")!="PASS" or decision.get("research_candidate") is not True:
        raise ValueError("Not research only")
    peers=comp["reference_count"]
    if type(peers) is not int or not 3<=peers<=4:raise ValueError("Insufficient peers")
    return {"fixture":away+" @ "+home,"market":c.market,"selection":selection,
            "line":float(line) if line is not None else None,"american_price":int(price),
            "reference_count":peers,"market_probability":number(comp["conditional_probability"],0,1),
            "break_even":number(comp["break_even_conditional"],0,1),
            "conservative_conditional_ev":number(decision["conservative_conditional_ev"],0,1000),
            "expires_at":iso(expires),"status":"RESEARCH_ONLY"}


def build_feed(board,rows,tickets,*,captured_at,now,settlement,scope_ok):
    """Project only exact private candidates and tickets with visible holds."""
    if (scope_ok is not True or not aware(captured_at) or not aware(now)
            or not captured_at<=now<captured_at+timedelta(minutes=5)
            or not isinstance(settlement,SettlementScope)):
        return empty("EVIDENCE_EXPIRED_OR_UNVERIFIED")
    try:
        approved=settlement.approved(now)
        expiry=min(rule.valid_until for rule in settlement.rules if (rule.book,rule.market) in approved)
        events={str(e["id"]):e for e in board}
        if len(events)!=len(board) or not approved:return empty("SETTLEMENT_OR_BOARD_HELD")
        fixtures={(frozenset((e["home_team"],e["away_team"])),stamp(e["commence_time"])) for e in board}
        if len(fixtures)!=len(board):return empty("AMBIGUOUS_FIXTURE")
    except (ValueError,TypeError,KeyError,AttributeError):
        return empty("SETTLEMENT_OR_BOARD_HELD")
    candidates=[];indices={};expires=[]
    for row in rows[:MAX_ROWS]:
        try:
            q=row["target_quote"]
            v=candidate_row(events[q.contract.event],row,now,expiry,captured_at)
            if q.contract in indices:raise ValueError("Ambiguous candidate")
            indices[q.contract]=len(candidates)
            candidates.append(v);expires.append(stamp(v["expires_at"]))
        except (ValueError,TypeError,KeyError,AttributeError,OverflowError):
            continue
    if rows and not candidates:return empty("NO_CURRENT_VERIFIED_CANDIDATES")
    views=[]
    for t in tickets[:MAX_TICKETS]:
        if t.get("status")!="PASS" or t.get("promotion") is not False:continue
        try:
            legs=[indices[q.contract] for q in t["legs"]]
            if len(set(legs))!=len(legs) or not 2<=len(legs)<=6:continue
            joint=t.get("joint")
            status=t["joint_status"]
            if status=="EVALUATION_EXPIRED":continue
            probability=None
            if status in ("ALIGNED_RESEARCH_VERIFIED","JOINT_RESEARCH_VERIFIED"):
                pure_game=all(q.contract.market in GAME_MARKETS for q in t["legs"])
                if (t["kind"]!="SGP" or pure_game!=(status=="JOINT_RESEARCH_VERIFIED")
                        or not isinstance(joint,dict) or joint.get("status")!="RESEARCH_ONLY"
                        or any(joint.get(k) is not False for k in ("promotion","settlement_verified","validated"))):
                    continue
                if status=="ALIGNED_RESEARCH_VERIFIED":
                    valid=stamp(joint.get("identity_valid_until"))
                    if not valid or valid<=now:continue
                    expires.append(valid)
                probability=number(joint["all_win_probability"],0,1)
            if t["kind"] not in ("SGP","MULTI_GAME","MIXED"):continue
            views.append({"kind":t["kind"],"legs":legs,"joint_status":label(status),
                "all_win_probability":probability,"combined_quote_status":label(t["quote_status"]),"status":"RESEARCH_ONLY"})
        except (ValueError,TypeError,KeyError,AttributeError,OverflowError):
            continue
    expires_at=min([expiry,captured_at+timedelta(minutes=5),*expires])
    if expires_at<=now:return empty("EVIDENCE_EXPIRED_OR_UNVERIFIED")
    return {"schema":SCHEMA,"status":"RESEARCH_ONLY","reason":None,
            "evaluated_at":iso(now),"expires_at":iso(expires_at),"candidates":candidates,
            "tickets":views,"promotion":False,"plays":[]}
