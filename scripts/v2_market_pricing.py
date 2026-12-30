"""V2 pricing primitives. Research only; no recommendation or deployment."""
import math
from numbers import Real

def _finite(value):
    if isinstance(value, bool) or not isinstance(value, Real) or not math.isfinite(value):
        raise ValueError("Expected finite numeric value")
    return float(value)

def decimal_odds(american):
    a = _finite(american)
    if abs(a) < 100:
        raise ValueError("Invalid American odds")
    return 1 + (a / 100 if a > 0 else 100 / -a)

def implied_probability(american):
    return 1 / decimal_odds(american)

def fair_two_way(first, second):
    """Proportional de-vig, conditional on a decisive result.
    Inputs must be opposite sides of the identical contract and snapshot.
    This is a market estimate, not a calibrated forecast.
    """
    a, b = implied_probability(first), implied_probability(second)
    return a / (a + b), b / (a + b)

def expected_return(american, win, push=0):
    """Net expected return per unit staked; pushes refund stake."""
    d = decimal_odds(american)
    w, p = _finite(win), _finite(push)
    if w < 0 or p < 0 or w + p > 1:
        raise ValueError("Invalid outcome probabilities")
    return w * (d - 1) - (1 - w - p)

def market_comparison(target, reference_pairs):
    """Reference pairs must exclude target book, match line and settlement,
    and be contemporaneous. Caller must enforce those constraints.
    Returns conditional market estimate, not a betting recommendation.
    """
    estimates = sorted(fair_two_way(a, b)[0] for a, b in reference_pairs)
    if not estimates:
        raise ValueError("No reference prices")
    n = len(estimates)
    median = (estimates[(n-1)//2] + estimates[n//2]) / 2
    return {"reference_count": n, "conditional_probability": median,
            "reference_low": estimates[0], "reference_high": estimates[-1],
            "break_even_conditional": implied_probability(target),
            "conditional_expected_return": expected_return(target, median)}
