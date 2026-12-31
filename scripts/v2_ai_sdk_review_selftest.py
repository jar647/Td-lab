"""Test the pinned SDK and the real dual-review call path without live requests."""
import json
import httpx
from scripts.v2_ai_sdk_probe import official_client
from scripts.v2_ai_smoke import smoke,CONTEXT,EXPECTED
from scripts.v2_dual_review import MODELS
from scripts.v2_verified_ai import sdk_post,review_payload,ENDPOINT

def check():
    observed=[]
    def mock(req):
        assert str(req.url)==ENDPOINT and req.method=="POST"
        assert req.headers.get("authorization")=="Bearer mock-key"
        body=json.loads(req.content)
        model=body["model"]
        assert body==review_payload(model,CONTEXT)
        observed.append(model)
        return httpx.Response(200,json={"id":"mock","object":"chat.completion","created":0,"model":model,
            "choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":json.dumps({"flags":EXPECTED})}}],
            "usage":{"prompt_tokens":200,"completion_tokens":50,"total_tokens":250}})
    factory=lambda key:official_client(key,transport=httpx.MockTransport(mock))
    report=smoke("mock-key",lambda req,timeout:sdk_post(req,timeout,client_factory=factory))
    assert report["status"]=="SYNTHETIC_DUAL_REVIEW_VERIFIED",report
    assert observed==list(MODELS) and report["total_tokens"]==500
    print("V2_AI_SDK_REVIEW_WIRE_VERIFIED",len(observed),"mock calls; no live requests")

if __name__=="__main__":check()
