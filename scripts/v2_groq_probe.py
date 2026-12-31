"""Manual synthetic-only probe. Never reads sportsbook data."""
import os
import json
from urllib.error import HTTPError
from urllib.request import Request,urlopen
from scripts.v2_ai_review import apply_review

def main():
    key=os.environ["GROQ_API_KEY"]
    model=os.environ.get("GROQ_PROBE_MODEL","openai/gpt-oss-120b")
    if model not in ("openai/gpt-oss-120b","openai/gpt-oss-20b"):
        raise ValueError("Unsupported probe model")
    payload={"model":model,"messages":[{"role":"user","content":"Synthetic example: a fictional athlete has an unconfirmed injury. Return INJURY_UNCERTAINTY."}],"max_completion_tokens":512,"response_format":{"type":"json_schema","json_schema":{"name":"probe","strict":True,"schema":{"type":"object","additionalProperties":False,"required":["flags"],"properties":{"flags":{"type":"array","items":{"type":"string","enum":["INJURY_UNCERTAINTY"]}}}}}}}
    req=Request("https://api.groq.com/openai/v1/chat/completions",data=json.dumps(payload).encode(),headers={"Authorization":"Bearer "+key,"Content-Type":"application/json","User-Agent":"PropShop-V2/1.0"})
    try:
        with urlopen(req,timeout=20) as response:
            data=json.load(response)
    except HTTPError as exc:
        raw=exc.read(8192)
        known={"invalid_api_key","permission_denied","organization_restricted","model_not_found","rate_limit_exceeded","invalid_request_error","authentication_error","access_denied","insufficient_quota","billing_error","forbidden"}
        try:
            err=json.loads(raw).get("error",{})
            fields={k:err.get(k) if isinstance(err.get(k),str) and err.get(k) in known else "unclassified" for k in ("code","type")}
        except (ValueError,AttributeError,TypeError):
            fields={"body":"non-json","challenge":b"cloudflare" in raw.lower()}
        print("HTTP",exc.code,"diagnostic",fields,"content_type_json", "application/json" in exc.headers.get("Content-Type",""))
        raise SystemExit(1) from None
    review=json.loads(data["choices"][0]["message"]["content"])
    result=apply_review({"status":"PASS","reasons":[]},review)
    if result["ai_flags"]!=["INJURY_UNCERTAINTY"]:
        raise ValueError("Unexpected synthetic response")
    print("Synthetic Groq probe passed",model)

if __name__=="__main__":
    main()
