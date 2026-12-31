"""Synthetic end-to-end research queue check, never live odds, names or picks."""
import json
import os
from datetime import datetime,timedelta,timezone
from decimal import Decimal
from scripts.v2_ai_budget import Budget
from scripts.v2_ai_smoke import EXPECTED
from scripts.v2_dual_review import MODELS
from scripts.v2_market_contracts import Contract,Quote
from scripts.v2_verified_ai import IndependentContext,groq_reviewer,review_verified_queue,post,unique_object,MAX_RESPONSE

def queue_smoke(api_key,transport=post):
    report={"status":"CREDENTIAL_UNAVAILABLE","requests":0,"total_tokens":0,
            "models_verified":[],"deferred":None,"plays":None,"research_only":True}
    if not isinstance(api_key,str) or not api_key.strip() or any(c.isspace() for c in api_key):return report
    now=datetime(2026,12,31,tzinfo=timezone.utc)
    candidates=[]
    evidence={}
    for index in range(2):
        contract=Contract("NBA","synthetic-fixture","player_points",f"synthetic-player-{index}",Decimal("28.5"),"full","fixture","over")
        quote=Quote(contract,"hardrock",now-timedelta(seconds=20),now+timedelta(hours=1),-115,-105,True)
        candidates.append({"contract":contract,"target_quote":quote,"decision":{"status":"PASS","conservative_conditional_ev":.13}})
        evidence[contract]=IndependentContext(contract,now,"CONFIRMED","UNKNOWN","UNCERTAIN","UNKNOWN")
    def bounded(req,timeout):
        if report["requests"]>=2:raise ValueError("Request budget")
        report["requests"]+=1
        raw=transport(req,timeout)
        if isinstance(raw,bytes) and len(raw)<=MAX_RESPONSE:
            try:
                total=json.loads(raw,object_pairs_hook=unique_object)["usage"]["total_tokens"]
                if type(total) is int and 0<=total<=1000000:report["total_tokens"]+=total
            except Exception:pass
        return raw
    try:
        result=review_verified_queue({"status":"RESEARCH_ONLY","plays":[],"research_candidates":candidates},
            Budget(12,100000),lambda contract:evidence[contract],
            groq_reviewer(api_key,transport=bounded),clock=lambda:now)
        report["deferred"]=result["deferred"]
        report["plays"]=len(result["plays"])
        if len(result["reviewed"])==1:
            row=result["reviewed"][0]; decision=row["decision"]
            report["models_verified"]=[m for m in MODELS if m in decision.get("ai_reviews",{})]
            if (result["status"]=="RESEARCH_ONLY" and report["plays"]==0 and report["deferred"]==1
                and row["contract"]==candidates[0]["contract"] and decision["status"]=="PASS"
                and decision["conservative_conditional_ev"]==.13
                and decision.get("ai_flags")==EXPECTED and report["models_verified"]==list(MODELS)
                and report["requests"]==2 and 0<report["total_tokens"]<=3000):
                report["status"]="SYNTHETIC_QUEUE_VERIFIED"
                return report
    except Exception:pass
    report["status"]="QUEUE_VERIFICATION_HELD"
    return report

if __name__=="__main__":
    os.environ.pop("GROQ_LOG",None)
    result=queue_smoke(os.environ.get("GROQ_API_KEY",""))
    print("V2_AI_QUEUE",json.dumps(result,separators=(",",":")))
    if result["status"]!="SYNTHETIC_QUEUE_VERIFIED":raise SystemExit("Queue verification held")
