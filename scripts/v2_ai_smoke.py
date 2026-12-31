"""One opt-in synthetic two-model transport check. No live basketball data."""
import json
import os
import urllib.error
from scripts.v2_dual_review import MODELS,dual_review
from scripts.v2_verified_ai import groq_reviewer,post,MAX_RESPONSE,unique_object

CONTEXT={"injury":"CONFIRMED","role":"UNKNOWN","lineup":"UNCERTAIN","context":"UNKNOWN"}
EXPECTED=["CONTEXT_UNCERTAINTY","LINEUP_UNCERTAINTY","ROLE_UNCERTAINTY"]

def smoke(api_key,transport=post):
    report={"status":"CREDENTIAL_UNAVAILABLE","requests":0,"models_verified":[],
            "total_tokens":0,"failure":None,"research_only":True}
    # Missing secret must not cause a request or reveal any environment value.
    if not isinstance(api_key,str) or not api_key.strip():return report
    failure=None
    def bounded(request,timeout):
        nonlocal failure
        if report["requests"]>=2:
            failure="REQUEST_LIMIT"
            raise ValueError("Request limit")
        report["requests"]+=1
        try:
            raw=transport(request,timeout)
        except urllib.error.HTTPError as exc:
            failure={401:"AUTH_REJECTED",403:"ACCESS_REJECTED",429:"RATE_LIMITED",
                     400:"REQUEST_REJECTED",404:"MODEL_OR_ENDPOINT_UNAVAILABLE",
                     402:"BILLING_OR_QUOTA_HOLD"}.get(exc.code,"HTTP_UNAVAILABLE")
            raise ValueError("AI connection unavailable") from None
        except Exception:
            failure="TRANSPORT_UNAVAILABLE"
            raise ValueError("AI connection unavailable") from None
        # No response content, headers, key value, or raw provider error in logs.
        try:
            if not isinstance(raw,bytes) or len(raw)>MAX_RESPONSE:raise ValueError()
            usage=json.loads(raw,object_pairs_hook=unique_object)["usage"]["total_tokens"]
            if type(usage) is int and 0<=usage<=1000000:report["total_tokens"]+=usage
        except Exception:pass
        return raw
    try:
        reviewer=groq_reviewer(api_key,transport=bounded)
    except ValueError:
        report["failure"]="INVALID_CREDENTIAL_FORMAT"
        return report
    result=dual_review({"status":"PASS","reasons":[]},CONTEXT,reviewer)
    reviews=result.get("ai_reviews",{})
    report["models_verified"]=[m for m in MODELS if m in reviews]
    if (set(reviews)==set(MODELS) and result.get("ai_flags")==EXPECTED
        and result.get("status")=="PASS" and report["requests"]==2):
        report["status"]="SYNTHETIC_DUAL_REVIEW_VERIFIED"
    else:
        report["status"]="REVIEW_HELD"
        report["failure"]=failure or "RESPONSE_OR_CORRECTNESS_HOLD"
    return report

if __name__=="__main__":
    print("V2_AI_SMOKE",json.dumps(smoke(os.environ.get("GROQ_API_KEY","")),separators=(",",":")))
