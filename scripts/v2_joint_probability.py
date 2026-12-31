"""Research-only joint outcome estimator. Draw provenance must be verified upstream."""
from collections import Counter
from math import sqrt

def estimate(contracts,draws,min_draws=1000):
    contracts=tuple(contracts)
    if not 2<=len(contracts)<=6 or len(set(contracts))!=len(contracts):
        raise ValueError("Invalid legs")
    if type(min_draws) is not int or min_draws<1:
        raise ValueError("Invalid sample minimum")
    seen=set()
    counts=Counter()
    for draw in draws:
        key=draw["id"]
        if key in seen: raise ValueError("Duplicate draw")
        seen.add(key)
        outcomes=draw["outcomes"]
        if set(outcomes)!=set(contracts):
            raise ValueError("Unaligned draw")
        values=tuple(outcomes[c] for c in contracts)
        if any(v not in ("win","loss","push","void") for v in values):
            raise ValueError("Invalid outcome")
        counts[values]+=1
    n=len(seen)
    if n<min_draws: raise ValueError("Insufficient draws")
    wins=counts[("win",)*len(contracts)]
    p=wins/n
    z=1.96
    lower=(p+z*z/(2*n)-z*sqrt(p*(1-p)/n+z*z/(4*n*n)))/(1+z*z/n)
    return {"draws":n,"all_win_probability":p,"monte_carlo_lower_bound":max(0,lower),"outcome_counts":dict(counts),"validated":False}
