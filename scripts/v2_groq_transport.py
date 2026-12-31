"""Bounded transport for synthetic integration tests; no provider data."""
import json
from urllib.request import Request, urlopen
from scripts.v2_dual_review import MODELS
from scripts.v2_ai_review import review_schema, apply_review

def synthetic_reviewer(key, opener=urlopen):
    if not isinstance(key,str) or not key.strip():
        raise ValueError("Missing API credential")
    remaining=2
    def review(model, context):
        nonlocal remaining
        if model not in MODELS or context != {"synthetic":True,"scenario":"unconfirmed injury"}:
            raise ValueError("Only fixed synthetic context is permitted")
        if remaining<=0:
            raise RuntimeError("Synthetic request budget exhausted")
        remaining-=1
        schema=review_schema()
        # Local validation enforces uniqueness and cardinality.
        for field in ("uniqueItems","minItems","maxItems"):
            schema["properties"]["flags"].pop(field,None)
        payload={"model":model,"messages":[{"role":"user","content":"Fictional athlete with unconfirmed injury. Return INJURY_UNCERTAINTY only."}],"max_completion_tokens":512,"response_format":{"type":"json_schema","json_schema":{"name":"review","strict":True,"schema":schema}}}
        req=Request("https://api.groq.com/openai/v1/chat/completions",data=json.dumps(payload).encode(),headers={"Authorization":"Bearer "+key,"Content-Type":"application/json","User-Agent":"PropShop-V2/1.0"})
        with opener(req,timeout=20) as response:
            data=json.loads(response.read(65536))
        result=json.loads(data["choices"][0]["message"]["content"])
        apply_review({"status":"PASS"},result)
        return result
    return review
