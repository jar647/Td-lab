import json
import unittest
from urllib.error import HTTPError
from scripts.v2_ai_smoke import smoke,EXPECTED
from scripts.v2_dual_review import MODELS

class SmokeTests(unittest.TestCase):
    def ok(self,req,timeout):
        model=json.loads(req.data)["model"]
        return json.dumps({"model":model,"usage":{"prompt_tokens":200,"completion_tokens":50,"total_tokens":250},
            "choices":[{"finish_reason":"stop","message":{"content":json.dumps({"flags":EXPECTED})}}]}).encode()
    def test_success(self):
        r=smoke("test-key",self.ok)
        self.assertEqual(r["status"],"SYNTHETIC_DUAL_REVIEW_VERIFIED")
        self.assertEqual(r["models_verified"],list(MODELS))
        self.assertEqual(r["requests"],2);self.assertEqual(r["total_tokens"],500)
        self.assertTrue(r["research_only"])
    def test_missing_key(self):
        r=smoke("",lambda *a:self.fail("Unexpected call"))
        self.assertEqual(r["status"],"CREDENTIAL_UNAVAILABLE")
        self.assertEqual(r["requests"],0)
    def test_auth_and_rate_limit_never_retry(self):
        for code,expected in [(401,"AUTH_REJECTED"),(429,"RATE_LIMITED"),(402,"BILLING_OR_QUOTA_HOLD")]:
            def fail(*a):raise HTTPError("https://example.invalid",code,"secret body",{},None)
            r=smoke("test-key",fail)
            self.assertEqual(r["requests"],1)
            self.assertEqual(r["failure"],expected)
            self.assertNotIn("secret",str(r))
    def test_partial_result(self):
        def transport(req,timeout):
            if json.loads(req.data)["model"]==MODELS[1]:raise TimeoutError("credential")
            return self.ok(req,timeout)
        r=smoke("test-key",transport)
        self.assertEqual(r["models_verified"],[MODELS[0]])
        self.assertEqual(r["requests"],2)
        self.assertEqual(r["status"],"REVIEW_HELD")
        self.assertNotIn("credential",str(r))
    def test_malformed_result_held(self):
        r=smoke("test-key",lambda *a:b"private text")
        self.assertEqual(r["requests"],1)
        self.assertEqual(r["failure"],"RESPONSE_OR_CORRECTNESS_HOLD")
        self.assertNotIn("private text",str(r))

if __name__=="__main__":unittest.main()
