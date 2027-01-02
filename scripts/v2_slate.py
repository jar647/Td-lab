"""One snapshot in, research decisions out. No provider calls or live picks."""
from collections import defaultdict, Counter
from datetime import timedelta
from scripts.v2_market_contracts import compare,aware
from scripts.v2_decision_gate import evaluate

def analyze(quotes, now):
    """Caller must supply one verified capture; never promote research output."""
    groups=defaultdict(list)
    for q in quotes:
        groups[q.contract].append(q)
    candidates=[]
    rejected=Counter()
    for contract,group in groups.items():
        targets=set(q for q in group if q.book=="hardrock")
        if len(targets)!=1:
            rejected["missing_or_ambiguous_target"]+=1
            continue
        target=next(iter(targets))
        try:
            comparison=compare(target,group,now)
            decision=evaluate(target.price,comparison)
        except ValueError:
            rejected["invalid_or_insufficient_comparison"]+=1
            continue
        if decision["research_candidate"]:
            candidates.append({"contract":contract,"price":target.price,"target_quote":target,
                               "comparison":comparison,"decision":decision})
            if contract.sport=="NBA":
                # Conservative: even an unused quote in this matching group
                # may shorten validity; never lengthen reference freshness.
                candidates[-1]["quote_valid_until"]=min([target.start,*[q.observed+timedelta(minutes=5) for q in group if aware(q.observed)]])
        else:
            rejected["research_gate"]+=1
    candidates.sort(key=lambda r:r["decision"]["conservative_conditional_ev"],reverse=True)
    return {"status":"RESEARCH_ONLY","contracts_examined":len(groups),
            "research_candidates":candidates,"rejected":dict(rejected),
            "plays":[]}
