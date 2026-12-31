"""One read-only model catalog request; no generation and no provider details in logs."""
import json
import os
import urllib.error
import urllib.request
from scripts.v2_dual_review import MODELS
from scripts.v2_verified_ai import NoRedirect,MAX_RESPONSE,unique_object

ENDPOINT="https://api.groq.com/openai/v1/models"

def fetch(request):
    with urllib.request.build_opener(NoRedirect()).open(request,timeout=15) as response:
        return response.read(MAX_RESPONSE+1)

def check(api_key,loader=fetch):
    out={"status":"CREDENTIAL_UNAVAILABLE","requests":0,"http_status":None,
         "requested_models_listed":[],"error_format":None,"error_category":None}
    if not isinstance(api_key,str) or not api_key.strip() or any(c.isspace() for c in api_key):return out
    req=urllib.request.Request(ENDPOINT,headers={"Authorization":"Bearer "+api_key,"Accept":"application/json"},method="GET")
    out["requests"]=1
    try:
        data=loader(req)
        if not isinstance(data,bytes) or len(data)>MAX_RESPONSE:raise ValueError()
        obj=json.loads(data,object_pairs_hook=unique_object)
        models=obj["data"]
        if not isinstance(models,list) or not all(isinstance(m,dict) and isinstance(m.get("id"),str) for m in models):
            raise ValueError()
        out.update(status="CATALOG_REACHABLE",http_status=200,requested_models_listed=[m for m in MODELS if any(row["id"]==m for row in models)])
    except urllib.error.HTTPError as exc:
        out.update(status="CATALOG_ACCESS_HELD",http_status=exc.code)
        try:
            raw=exc.read(MAX_RESPONSE+1)
            if len(raw)>MAX_RESPONSE:raise ValueError()
            obj=json.loads(raw,object_pairs_hook=unique_object)
            err=obj.get("error")
            if not isinstance(err,dict):raise ValueError()
            out["error_format"]="API_JSON"
            # Convert broad known restriction classes to fixed labels only.
            detail=" ".join(str(err.get(k,"")) for k in ("code","type","message")).casefold()
            if any(x in detail for x in ("country","region","territory","location")):
                out["error_category"]="REGION_RESTRICTION"
            elif any(x in detail for x in ("model permission","model is not allowed","model access","model_permission")):
                out["error_category"]="MODEL_PERMISSION"
            elif any(x in detail for x in ("organization","project","permission","forbidden")):
                out["error_category"]="ACCOUNT_OR_PROJECT_PERMISSION"
            elif "quota" in detail or "billing" in detail:
                out["error_category"]="QUOTA_OR_BILLING"
        except Exception:
            out["error_format"]="NON_API_OR_UNREADABLE"
        finally:exc.close()
    except Exception:
        out["status"]="CATALOG_UNAVAILABLE"
    return out

if __name__=="__main__":
    print("V2_AI_ACCESS",json.dumps(check(os.environ.get("GROQ_API_KEY","")),separators=(",",":")))
