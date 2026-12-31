"""Offline AI review protocol. No network calls or provider data exports."""
ALLOWED_FLAGS=frozenset({"INJURY_UNCERTAINTY","ROLE_UNCERTAINTY","LINEUP_UNCERTAINTY","CONTEXT_UNCERTAINTY","NO_ADDITIONAL_CONCERN"})

def review_schema():
    return {"type":"object","additionalProperties":False,
            "required":["flags"],
            "properties":{"flags":{"type":"array","minItems":1,"maxItems":4,
                "uniqueItems":True,"items":{"type":"string","enum":sorted(ALLOWED_FLAGS)}}}}

def apply_review(decision, review):
    """AI can flag uncertainty but cannot change odds, EV, or approve a play."""
    if not isinstance(review,dict) or set(review)!={"flags"}:
        raise ValueError("Invalid AI review")
    flags=review["flags"]
    if not isinstance(flags,list) or not 1<=len(flags)<=4 or any(not isinstance(f,str) or f not in ALLOWED_FLAGS for f in flags) or len(set(flags))!=len(flags):
        raise ValueError("Invalid AI flags")
    if "NO_ADDITIONAL_CONCERN" in flags and len(flags)!=1:
        raise ValueError("Contradictory AI flags")
    result=dict(decision)
    result["ai_flags"]=list(flags)
    if flags!=["NO_ADDITIONAL_CONCERN"]:
        result["status"]="PASS"
        result["reasons"]=[*decision.get("reasons",[]),"AI_CONTEXT_REVIEW_REQUIRED"]
    return result
