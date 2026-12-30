"""One-sided anytime TD quotes cannot establish de-vigged probabilities.
First TD is a distinct multi-outcome market and is not handled here.
"""
from scripts.v2_market_pricing import decimal_odds, implied_probability
from scripts.v2_market_contracts import compare

def diagnose(target_price, reference_prices):
    """Prices must already be matched by identity, market, time and settlement.
    This is a descriptive price comparison only, never an EV estimate.
    """
    target=decimal_odds(target_price)
    refs=[decimal_odds(p) for p in reference_prices]
    return {"status":"PASS","reason":"ONE_SIDED_MARKET_UNCALIBRATED",
            "reference_count":len(refs),"break_even":implied_probability(target_price),
            "better_than_all_references":len(refs)>=3 and target>max(refs),
            "fair_probability":None,"expected_return":None}

def two_way(target, references, now):
    """Explicit Yes/No pairs only; upstream must verify opposite side and settlement."""
    c=target.contract
    if c.sport!="NFL" or c.market!="player_anytime_td" or c.side!="yes" or c.line is not None:
        raise ValueError("Expected NFL anytime TD Yes contract")
    return compare(target,references,now)
