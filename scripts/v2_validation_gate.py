"""Provisional research screening, never authorization to deploy."""
from math import isfinite
def screen(report,model,*,min_common=500,min_selected=100,min_closing_fraction=.8,min_coverage=.9):
    if model not in ("v2_math","v2_ai"):
        raise ValueError("Unknown challenger")
    if min_common<=0 or min_selected<=0 or not 0<min_closing_fraction<=1 or not 0<min_coverage<=1:
        raise ValueError("Invalid thresholds")
    reasons=[]
    common=report["common"]
    total=report["opportunities"]
    if common<min_common or not total or common/total<min_coverage:
        reasons.append("INSUFFICIENT_COMMON_COVERAGE")
    challenger=report["models"][model]
    baseline=report["models"]["v1" if model=="v2_math" else "v2_math"]
    selected=challenger["selected"]
    def number(x):
        return isinstance(x,(int,float)) and not isinstance(x,bool) and isfinite(x)
    if selected["decisive"]<min_selected:
        reasons.append("INSUFFICIENT_DECISIVE_BETS")
    if not selected["stake"] or selected["closing_count"]/selected["stake"]<min_closing_fraction:
        reasons.append("INSUFFICIENT_CLOSING_COVERAGE")
    for key in ("roi","mean_fair_clv"):
        x=selected[key]
        if not number(x) or x<=0: reasons.append("NONPOSITIVE_"+key.upper())
    for key in ("brier","log_loss"):
        a,b=challenger["all_common"][key],baseline["all_common"][key]
        if not number(a) or not number(b) or a>b:
            reasons.append("NO_CALIBRATION_IMPROVEMENT_"+key.upper())
    return {"status":"REVIEW_REQUIRED" if not reasons else "INSUFFICIENT_EVIDENCE","reasons":reasons,"promotion":False,"provisional":True}
