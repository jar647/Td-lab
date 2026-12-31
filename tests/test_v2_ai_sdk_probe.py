import unittest
from types import SimpleNamespace
from scripts.v2_ai_sdk_probe import sdk_catalog,sdk_chat,MODELS

class FakeClient:
    def __init__(self,call):self.models=SimpleNamespace(list=call)
    def __enter__(self):return self
    def __exit__(self,*args):return False

class SDKProbeTests(unittest.TestCase):
    def test_missing_key(self):
        self.assertEqual(sdk_catalog("",lambda _:self.fail("must not open"))["requests"],0)
    def test_single_catalog_call(self):
        calls=[]
        def call():
            calls.append(1)
            return SimpleNamespace(data=[SimpleNamespace(id=m) for m in MODELS])
        out=sdk_catalog("test-secret",lambda _:FakeClient(call))
        self.assertEqual(calls,[1])
        self.assertEqual(out["status"],"SDK_CATALOG_VERIFIED")
        self.assertNotIn("test-secret",str(out))
    def test_permission_denial_is_not_retried(self):
        calls=[]
        class Error(Exception):
            status_code=403
            response=SimpleNamespace(content=b"private",json=lambda:{"cloudflare_error":True,"status":403,"error_code":1010,"owner_action_required":True,"detail":"private"})
        def call():
            calls.append(1)
            raise Error("private")
        out=sdk_catalog("test-secret",lambda _:FakeClient(call))
        self.assertEqual(calls,[1])
        self.assertEqual(out["cloudflare_error_code"],1010)
        self.assertTrue(out["owner_action_required"])
        self.assertEqual(out["status"],"SDK_ACCESS_HELD")
        self.assertNotIn("private",str(out))
    def test_missing_model_fails_closed(self):
        out=sdk_catalog("test-secret",lambda _:FakeClient(lambda:SimpleNamespace(data=[])))
        self.assertEqual(out["status"],"SDK_MODELS_MISSING")

class SDKChatTests(unittest.TestCase):
    def test_one_synthetic_completion_and_no_raw_text(self):
        calls=[]
        def create(**kw):
            calls.append(kw)
            return SimpleNamespace(model=MODELS[0],
                usage=SimpleNamespace(total_tokens=19),
                choices=[SimpleNamespace(finish_reason="stop",message=SimpleNamespace(content="OK"))])
        client=FakeClient(None)
        client.chat=SimpleNamespace(completions=SimpleNamespace(create=create))
        out=sdk_chat("test-secret",lambda _:client)
        self.assertEqual(len(calls),1)
        self.assertEqual(calls[0]["messages"],[{"role":"user","content":"Reply exactly OK."}])
        self.assertEqual(calls[0]["max_completion_tokens"],96)
        self.assertEqual(out["status"],"SDK_CHAT_VERIFIED")
        self.assertNotIn("test-secret",str(out))
    def test_denial_fails_closed_without_retry(self):
        calls=[]
        class Error(Exception):
            status_code=403
            response=SimpleNamespace(content=b"private",json=lambda:{"cloudflare_error":True,"status":403,"error_code":1010})
        def create(**kw):
            calls.append(1)
            raise Error("private")
        client=FakeClient(None)
        client.chat=SimpleNamespace(completions=SimpleNamespace(create=create))
        out=sdk_chat("test-secret",lambda _:client)
        self.assertEqual(calls,[1])
        self.assertEqual(out["status"],"SDK_CHAT_ACCESS_HELD")
        self.assertEqual(out["cloudflare_error_code"],1010)
        self.assertNotIn("private",str(out))
    def test_missing_key(self):
        self.assertEqual(sdk_chat("",lambda _:self.fail("must not open"))["requests"],0)
if __name__=="__main__":unittest.main()
