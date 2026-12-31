"""Single read-only catalog probe through Groq's documented Python SDK."""
import json
import os
from scripts.v2_dual_review import MODELS

# SDK 1.7.0 resource paths already include /openai/v1.
# This host-only base is verified by the actual SDK mock-wire self-test.
BASE_URL="https://api.groq.com"

def official_client(key,transport=None):
    os.environ.pop("GROQ_LOG",None)
    import httpx
    import groq
    if groq.__version__!="1.7.0":raise ValueError("Unverified Groq SDK version")
    from groq import Groq
    # Keep the SDK's real client identification, normal TLS and configured network.
    # Never use proxy overrides, custom User-Agent, redirects, or auto retries.
    return Groq(api_key=key,base_url=BASE_URL,max_retries=0,timeout=15.0,
                http_client=httpx.Client(follow_redirects=False,timeout=15.0,transport=transport))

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

def sdk_chat(key,client_factory=official_client):
    """One synthetic inference using the documented SDK; no retries or live data."""
    report={"status":"CREDENTIAL_UNAVAILABLE","requests":0,"http_status":None,
            "model_verified":False,"total_tokens":None,"cloudflare_error_code":None}
    if not isinstance(key,str) or not key or any(c.isspace() for c in key):return report
    try:
        with client_factory(key) as client:
            report["requests"]=1
            response=client.chat.completions.create(model=MODELS[0],
                messages=[{"role":"user","content":"Reply exactly OK."}],
                temperature=0,reasoning_effort="low",max_completion_tokens=96)
            report["http_status"]=200
            usage=getattr(response,"usage",None)
            total=getattr(usage,"total_tokens",None)
            if type(total) is int and 0<=total<=10000:report["total_tokens"]=total
            if (getattr(response,"model",None)==MODELS[0] and len(response.choices)==1
                and response.choices[0].finish_reason=="stop"
                and response.choices[0].message.content=="OK"
                and report["total_tokens"] is not None):
                report.update(status="SDK_CHAT_VERIFIED",model_verified=True)
            else:report["status"]="SDK_CHAT_RESPONSE_HELD"
    except Exception as exc:
        report["status"]="SDK_CHAT_ACCESS_HELD"
        code=getattr(exc,"status_code",None)
        if type(code) is int and 400<=code<=599:report["http_status"]=code
        try:
            response=exc.response
            if len(response.content)<=65536:
                obj=response.json()
                edge_code=obj.get("error_code")
                if (obj.get("cloudflare_error") is True and obj.get("status")==code
                    and type(edge_code) is int and 1000<=edge_code<=1999):
                    report["cloudflare_error_code"]=edge_code
        except Exception:pass
    return report

if __name__=="__main__":
    # The SDK's optional debug logging must not expose HTTP information.
    os.environ.pop("GROQ_LOG",None)
    import sys
    if sys.argv[1:]==["--chat"]:
        print("V2_AI_SDK_CHAT",json.dumps(sdk_chat(os.environ.get("GROQ_API_KEY","")),separators=(",",":")))
    elif not sys.argv[1:]:
        print("V2_AI_SDK",json.dumps(sdk_catalog(os.environ.get("GROQ_API_KEY","")),separators=(",",":")))
    else:raise SystemExit("Unsupported probe")
