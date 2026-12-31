"""Research-only parlay evaluation; no independence assumption or live picks."""
from dataclasses import dataclass
from datetime import timedelta
from math import isfinite
from scripts.v2_market_contracts import aware, quote_interval
from scripts.v2_market_pricing import decimal_odds

@dataclass(frozen=True)
class TicketQuote:
    contracts: tuple
    book: str
    price: float
    observed: object

def evaluate(legs,quote,now,joint_probability=None):
    legs=tuple(legs)
    if not aware(now) or not 2<=len(legs)<=6:
        raise ValueError("Invalid ticket")
    contracts=tuple(q.contract for q in legs)
    if len(set(contracts))!=len(contracts):
        raise ValueError("Duplicate leg")
    players=[(c.sport,c.participant) for c in contracts if c.market.startswith("player_")]
    if len(set(players))!=len(players):
        raise ValueError("Duplicate player")
    if any(q.book!="hardrock" or q.main_line is not True or not aware(q.start) or not aware(q.observed) or not q.observed<=now<q.start or now-q.observed>timedelta(minutes=5) for q in legs):
        raise ValueError("Invalid leg quote")
    intervals=[quote_interval(q) for q in legs]
    if any(not first<=last<=now or last-first>timedelta(minutes=2) for first,last in intervals):
        raise ValueError("Invalid leg interval")
    events={(c.sport,c.event) for c in contracts}
    kind="SGP" if len(events)==1 else "MULTI_GAME" if len(events)==len(legs) else "MIXED"
    result={"kind":kind,"status":"PASS","expected_return":None,"reasons":[]}
    if quote is None:
        result["reasons"].append("ACTUAL_TICKET_QUOTE_REQUIRED")
        return result
    if quote.book!="hardrock" or len(quote.contracts)!=len(contracts) or set(quote.contracts)!=set(contracts) or not aware(quote.observed) or not max(last for _,last in intervals)<=quote.observed<=now or now-quote.observed>timedelta(minutes=2):
        raise ValueError("Invalid combined quote")
    d=decimal_odds(quote.price)
    result["break_even"]=1/d
    result["target_range"]=400<=quote.price<=600
    if joint_probability is not None:
        if isinstance(joint_probability,bool) or not isfinite(joint_probability) or not 0<=joint_probability<=1:
            raise ValueError("Invalid joint probability")
        result["all_win_return_assuming_other_outcomes_lose"]=d*joint_probability-1
    result["reasons"].append("JOINT_SETTLEMENT_MODEL_NOT_VALIDATED")
    return result
