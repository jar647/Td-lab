"""Research pipeline. No ticket promotion or unverified settlement EV."""
from scripts.v2_parlay_candidates import construct
from scripts.v2_parlay_pricing import evaluate
from scripts.v2_joint_probability import estimate

def run(candidates,now,quote_for,draws_for,**policy):
    built=construct(candidates,now,**policy)
    reviewed=[]
    for ticket in built["tickets"]:
        legs=ticket["legs"]
        contracts=tuple(q.contract for q in legs)
        row={**ticket,"diagnostics":None,"joint":None}
        try:
            quote=quote_for(contracts)
            result=evaluate(legs,quote,now)
            row["diagnostics"]=result
            if quote is not None:
                joint=estimate(contracts,draws_for(contracts))
                row["joint"]=joint
                row["diagnostics"]=evaluate(legs,quote,now,joint["all_win_probability"])
                row["research_lower_return"]=joint["monte_carlo_lower_bound"]/result["break_even"]-1
        except (ValueError,KeyError,TypeError):
            row["error"]="INVALID_OR_UNAVAILABLE_EVIDENCE"
        reviewed.append(row)
    reviewed.sort(key=lambda r:(not (r.get("diagnostics") or {}).get("target_range",False),-r.get("research_lower_return",float("-inf"))))
    return {"status":"RESEARCH_ONLY","tickets":reviewed,"eligible_combinations":built["eligible_combinations"],"plays":[]}
