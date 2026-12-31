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

def network_check(loader=fetch):
    """Unauthenticated reachability check, no secret or model completion."""
    out={"status":"NETWORK_UNVERIFIED","requests":1,"http_status":None,
         "explicit_network_policy":False,"proxy_header_present":False,"api_error_json":False,
         "response_format":"UNKNOWN","response_bytes":None,"edge_family":"UNKNOWN",
         "edge_challenge":False,"via_present":False,"request_id_present":False,
         "cloudflare_error_code":None,"cloudflare_error_category":None,
         "retryable":None,"owner_action_required":None}
    req=urllib.request.Request(ENDPOINT,headers={"Accept":"application/json"},method="GET")
    try:
        loader(req)
        out.update(status="CATALOG_REACHABLE_WITHOUT_AUTH",http_status=200)
    except urllib.error.HTTPError as exc:
        out["http_status"]=exc.code
        try:
            headers={str(k).casefold():str(v) for k,v in (exc.headers or {}).items()}
            server=headers.get("server","").casefold()
            out["via_present"]="via" in headers
            out["request_id_present"]=any(k in headers for k in ("x-request-id","x-groq-request-id","cf-ray"))
            if "cf-ray" in headers or server=="cloudflare":
                out["edge_family"]="CLOUDFLARE"
            elif server.startswith("envoy") or "x-envoy-upstream-service-time" in headers:
                out["edge_family"]="ENVOY"
            elif "x-amz-cf-id" in headers or server=="cloudfront":
                out["edge_family"]="CLOUDFRONT"
            elif "x-akamai-request-id" in headers or server=="akamaighost":
                out["edge_family"]="AKAMAI"
            media=headers.get("content-type","").split(";",1)[0].strip().casefold()
            out["response_format"]={"application/json":"JSON","text/html":"HTML","text/plain":"TEXT"}.get(media,"UNKNOWN")
            out["edge_challenge"]=headers.get("cf-mitigated","").casefold()=="challenge"
            out["proxy_header_present"]=any(headers.get(k) is not None for k in
                ("x-mitmproxy-blocked-reason","proxy-authenticate","x-proxy-error","x-egress-block-reason"))
            raw=exc.read(MAX_RESPONSE+1)
            if len(raw)<=MAX_RESPONSE:
                out["response_bytes"]=len(raw)
                body=raw.decode("utf-8",errors="replace").casefold()
                if out["response_format"]=="UNKNOWN":
                    if body.lstrip().startswith(("<!doctype html","<html")):out["response_format"]="HTML"
                    elif body.strip() in {"forbidden","access denied","403 forbidden"}:out["response_format"]="GENERIC_REJECTION"
                # A CDN header alone is not proof the CDN blocked the call.
                if out["edge_family"]=="CLOUDFLARE" and any(m in body for m in
                    ("error 1020","sorry, you have been blocked","attention required!","just a moment...")):
                    out["edge_challenge"]=True
                # Only explicit network-policy language qualifies; ordinary 403 does not.
                markers=("blocked by network policy","blocked by proxy","blocked by egress",
                         "network access denied","network access is restricted",
                         "not in the allowlist","not on the allowlist","not allowlisted",
                         "egress policy","proxy policy","url is not allowed","domain is not allowed",
                         "request blocked by policy","blocked by the proxy","network access restricted",
                         "blocked: only https requests are allowed")
                out["explicit_network_policy"]=out["proxy_header_present"] or any(m in body for m in markers)
                try:
                    obj=json.loads(raw,object_pairs_hook=unique_object)
                    out["api_error_json"]=isinstance(obj.get("error"),dict)
                    # Cloudflare documents these fields explicitly. Accept only
                    # fixed categories, bounded codes and actual boolean values.
                    code=obj.get("error_code")
                    if (out["edge_family"]=="CLOUDFLARE" and obj.get("cloudflare_error") is True
                        and type(code) is int and (1000<=code<=1999 or 400<=code<=599)
                        and obj.get("status")==exc.code):
                        out["cloudflare_error_code"]=code
                        category=obj.get("error_category")
                        if category in ("access_denied","rate_limit","dns","config","tls","legal",
                                        "worker","rewrite","snippet","unsupported","origin"):
                            out["cloudflare_error_category"]=category
                        for field in ("retryable","owner_action_required"):
                            if type(obj.get(field)) is bool:out[field]=obj[field]
                except (ValueError,TypeError,AttributeError):pass
            if out["explicit_network_policy"]:
                out["status"]="NETWORK_POLICY_RESTRICTION"
            elif exc.code==401 and out["api_error_json"]:
                out["status"]="API_REACHABLE_AUTH_REQUIRED"
            elif out["cloudflare_error_code"] is not None:
                out["status"]="CLOUDFLARE_STRUCTURED_ERROR"
            elif exc.code==403 and out["edge_challenge"]:
                out["status"]="EDGE_CHALLENGE_DETECTED"
            elif exc.code==403:
                out["status"]="ACCESS_REJECTED_WITHOUT_CREDENTIAL"
            else:
                out["status"]="NETWORK_HTTP_HOLD"
        except Exception:
            out["status"]="NETWORK_HTTP_HOLD"
        finally:exc.close()
    except Exception:
        out["status"]="NETWORK_TRANSPORT_UNAVAILABLE"
    return out

if __name__=="__main__":
    print("V2_AI_ACCESS",json.dumps(check(os.environ.get("GROQ_API_KEY","")),separators=(",",":")))
