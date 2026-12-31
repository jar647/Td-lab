"""Offline research queue. No live promotion or external context by default."""
from datetime import datetime, timezone
from scripts.v2_ai_budget import shortlist
from scripts.v2_dual_review import dual_review

def review_queue(slate,budget,context_for,reviewer,*,clock=lambda:datetime.now(timezone.utc)):
    if slate.get("status")!="RESEARCH_ONLY" or slate.get("plays")!=[]:
        raise ValueError("Expected research-only slate")
    candidates=slate["research_candidates"]
    selected=shortlist(candidates,budget)
    reviewed=[]
    for candidate in selected:
        decision=dict(candidate["decision"])
        decision["status"]="PASS"
        try:
            context=context_for(candidate["contract"])
            if context is None:
                raise ValueError("Missing context")
        except Exception:
            decision["reasons"]=[*decision.get("reasons",[]),"AI_CONTEXT_UNAVAILABLE"]
        else:
            decision=dual_review(decision,context,reviewer)
        reviewed.append({**candidate,"decision":decision,"reviewed_at":clock()})
    return {"status":"RESEARCH_ONLY","reviewed":reviewed,
            "deferred":len(candidates)-len(selected),"plays":[]}
