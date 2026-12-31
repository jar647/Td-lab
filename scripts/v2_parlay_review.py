"""Attach existing per-leg AI context reviews to tickets without network calls."""
from scripts.v2_ai_review import apply_review
from scripts.v2_dual_review import MODELS
from scripts.v2_market_contracts import aware, quote_interval

def index_reviews(queue):
    if queue is None:
        return {}
    if queue.get("status") != "RESEARCH_ONLY" or queue.get("plays") != []:
        raise ValueError("Expected research-only reviews")
    indexed={}
    for row in queue["reviewed"]:
        contract=row["contract"]
        if contract in indexed:
            raise ValueError("Ambiguous AI review")
        indexed[contract]=row
    return indexed

def summarize(legs,indexed,now):
    """Review completion is not a ticket-level or correlation validation."""
    flags=set()
    missing=[]
    for q in legs:
        row=indexed.get(q.contract,{})
        stamp=row.get("reviewed_at")
        decision=row.get("decision",{})
        reviews=decision.get("ai_reviews",{})
        if (row.get("target_quote")!=q or not aware(stamp)
            or not quote_interval(q)[1]<=stamp<=now or decision.get("status")!="PASS"
            or not isinstance(reviews,dict) or set(reviews)!=set(MODELS)):
            missing.append(q.contract)
            continue
        try:
            leg_flags=set()
            for model in MODELS:
                checked=apply_review({"status":"PASS"},{"flags":reviews[model]})
                leg_flags.update(f for f in checked["ai_flags"] if f!="NO_ADDITIONAL_CONCERN")
            if decision.get("ai_flags")!=(sorted(leg_flags) or ["NO_ADDITIONAL_CONCERN"]):
                raise ValueError("Inconsistent AI review")
        except (ValueError,TypeError,KeyError):
            missing.append(q.contract)
            continue
        flags.update(leg_flags)
    return {"status":"PASS","flags":sorted(flags),"missing_contracts":missing,
            "complete":not missing,"ticket_context_validated":False}
