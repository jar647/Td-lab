"""Manual synthetic-only probe. Never reads sportsbook data."""
import os
import json
from urllib.request import Request,urlopen
from scripts.v2_ai_review import apply_review

def main():
    key=os.environ["GROQ_API_KEY"]
    payload={"model":"openai/gpt-oss-120b","messages":[{"role":"user","content":"Synthetic example: a fictional athlete has an unconfirmed injury. Return INJURY_UNCERTAINTY."}],"max_completion_tokens":512,"response_format":{"type":"json_schema","json_schema":{"name":"probe","strict":True,"schema":{"type":"object","additionalProperties":False,"required":["flags"],"properties":{"flags":{"type":"array","items":{"type":"string","enum":["INJURY_UNCERTAINTY"]}}}}}}}
    req=Request("https://api.groq.com/openai/v1/chat/completions",data=json.dumps(payload).encode(),headers={"Authorization":"Bearer "+key,"Content-Type":"application/json"})
    with urlopen(req,timeout=20) as response:
        data=json.load(response)
    review=json.loads(data["choices"][0]["message"]["content"])
    result=apply_review({"status":"PASS","reasons":[]},review)
    if result["ai_flags"]!=["INJURY_UNCERTAINTY"]:
        raise ValueError("Unexpected synthetic response")
    print("Synthetic Groq probe passed")

if __name__=="__main__":
    main()
