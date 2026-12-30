"""Shared NBA/NFL decision gate. No production promotion by default."""
from math import isfinite
from scripts.v2_market_pricing import expected_return, implied_probability

def evaluate(price, comparison, *, settlement_verified=False,
             model_validated=False, min_edge=.03):
    """Provisional research threshold; never treat market consensus as proven edge."""
    if not isfinite(min_edge) or not 0 < min_edge < 1:
        raise ValueError("Invalid research threshold")
    low,mid,high=(comparison[k] for k in ("reference_low","conditional_probability","reference_high"))
    count=comparison["reference_count"]
    if not all(isfinite(p) for p in (low,mid,high)) or not 0<=low<=mid<=high<=1:
        raise ValueError("Invalid reference range")
    ev=expected_return(price,mid)
    conservative=expected_return(price,low)
    reasons=[]
    if count<3: reasons.append("INSUFFICIENT_REFERENCES")
    if ev<min_edge: reasons.append("BELOW_RESEARCH_THRESHOLD")
    if conservative<=0: reasons.append("REFERENCE_DISAGREEMENT")
    if not settlement_verified: reasons.append("SETTLEMENT_UNVERIFIED")
    if not model_validated: reasons.append("MODEL_UNVALIDATED")
    return {"status":"PASS" if reasons else "ELIGIBLE",
            "reasons":reasons,"conditional_ev":ev,
            "conservative_conditional_ev":conservative,
            "break_even":implied_probability(price),
            "research_candidate":count>=3 and ev>=min_edge and conservative>0}
