"""Single read-only catalog probe through Groq's documented Python SDK."""
import json
import os
from scripts.v2_dual_review import MODELS

BASE_URL="https://api.groq.com/openai/v1"

def official_client(key):
    import httpx
    from groq import Groq
    # Keep the SDK's real client identification, normal TLS and configured network.
    # Never use proxy overrides, custom User-Agent, redirects, or auto retries.
    return Groq(api_key=key,base_url=BASE_URL,max_retries=0,timeout=15.0,
                http_client=httpx.Client(follow_redirects=False,timeout=15.0))

def sdk_catalog(key,client_factory=official_client):
    report={"status":"CREDENTIAL_UNAVAILABLE","requests":0,"http_status":None,
            "models_verified":[],"cloudflare_error_code":None,"owner_action_required":None}
    if not isinstance(key,str) or not key or any(c.isspace() for c in key):return report
    try:
        with client_factory(key) as client:
            report["requests"]=1
            page=client.models.list()
            ids={row.id for row in page.data if isinstance(row.id,str)}
            report["models_verified"]=[m for m in MODELS if m in ids]
            report["http_status"]=200
            report["status"]="SDK_CATALOG_VERIFIED" if set(report["models_verified"])==set(MODELS) else "SDK_MODELS_MISSING"
    except Exception as exc:
        # Do not print exception strings, provider bodies, or headers.
        report["status"]="SDK_ACCESS_HELD"
        code=getattr(exc,"status_code",None)
        if type(code) is int and 400<=code<=599:
            report["http_status"]=code
        try:
            response=exc.response
            if len(response.content)<=65536:
                obj=response.json()
                edge_code=obj.get("error_code")
                if (obj.get("cloudflare_error") is True and obj.get("status")==code
                    and type(edge_code) is int and 1000<=edge_code<=1999):
                    report["cloudflare_error_code"]=edge_code
                    if type(obj.get("owner_action_required")) is bool:
                        report["owner_action_required"]=obj["owner_action_required"]
        except Exception:pass
    return report

if __name__=="__main__":
    # The SDK's optional debug logging must not expose HTTP information.
    os.environ.pop("GROQ_LOG",None)
    result=sdk_catalog(os.environ.get("GROQ_API_KEY",""))
    print("V2_AI_SDK",json.dumps(result,separators=(",",":")))
