"""Offline orchestration; callers supply verified context and review transport."""
from scripts.v2_ai_review import apply_review

MODELS=("openai/gpt-oss-120b","openai/gpt-oss-20b")

def dual_review(decision, context, reviewer):
    result=dict(decision)
    reviews={}
    flags=set()
    for model in MODELS:
        try:
            review=reviewer(model,context)
            checked=apply_review(decision,review)
            reviews[model]=checked["ai_flags"]
            flags.update(f for f in checked["ai_flags"] if f!="NO_ADDITIONAL_CONCERN")
        except Exception:
            result["status"]="PASS"
            result["reasons"]=[*decision.get("reasons",[]),"AI_REVIEW_UNAVAILABLE"]
            result["ai_reviews"]=reviews
            return result
    result["ai_reviews"]=reviews
    result["ai_flags"]=sorted(flags) or ["NO_ADDITIONAL_CONCERN"]
    if flags:
        result["status"]="PASS"
        result["reasons"]=[*decision.get("reasons",[]),"AI_CONTEXT_REVIEW_REQUIRED"]
    return result
