import unittest
from types import SimpleNamespace
from scripts.v2_ai_sdk_probe import sdk_catalog,MODELS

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

if __name__=="__main__":unittest.main()
