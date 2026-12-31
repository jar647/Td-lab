"""Real SDK wire validation against an in-memory transport; never opens a network."""
import json
import httpx
from scripts.v2_ai_sdk_probe import official_client,sdk_catalog,sdk_chat,MODELS

def check():
    observed=[]
    def mock(req):
        observed.append((req.method,str(req.url)))
        assert req.headers.get("authorization")=="Bearer mock-key"
        if req.method=="GET":
            return httpx.Response(200,json={"object":"list","data":[
                {"id":m,"object":"model","created":0,"owned_by":"mock"} for m in MODELS]})
        body=json.loads(req.content)
        assert body["model"]==MODELS[0] and body["max_completion_tokens"]==96
        assert body["messages"]==[{"role":"user","content":"Reply exactly OK."}]
        return httpx.Response(200,json={"id":"mock","object":"chat.completion","created":0,
            "model":MODELS[0],"choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":"OK"}}],
            "usage":{"prompt_tokens":10,"completion_tokens":9,"total_tokens":19}})
    factory=lambda key:official_client(key,transport=httpx.MockTransport(mock))
    assert sdk_catalog("mock-key",factory)["status"]=="SDK_CATALOG_VERIFIED"
    assert sdk_chat("mock-key",factory)["status"]=="SDK_CHAT_VERIFIED"
    print("V2_AI_SDK_MOCK_URLS",json.dumps(observed))
    assert observed==[("GET","https://api.groq.com/openai/v1/models"),
                      ("POST","https://api.groq.com/openai/v1/chat/completions")]
    print("V2_AI_SDK_WIRE_VERIFIED",len(observed),"mock calls; no live requests")

if __name__=="__main__":check()
