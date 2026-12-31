import json
import unittest
from scripts.v2_ai_queue_smoke import queue_smoke
from scripts.v2_ai_smoke import EXPECTED
from scripts.v2_dual_review import MODELS

class QueueSmokeTests(unittest.TestCase):
    def ok(self,req,timeout):
        raw=req.data.decode()
        for private in ("synthetic-fixture","synthetic-player","28.5","-115","hardrock"):
            self.assertNotIn(private,raw)
        return json.dumps({"model":json.loads(raw)["model"],
            "usage":{"prompt_tokens":200,"completion_tokens":50,"total_tokens":250},
            "choices":[{"finish_reason":"stop","message":{"content":json.dumps({"flags":EXPECTED})}}]}).encode()
    def test_budgeted_queue_with_two_models(self):
        r=queue_smoke("mock-key",self.ok)
        self.assertEqual(r["status"],"SYNTHETIC_QUEUE_VERIFIED")
        self.assertEqual(r["models_verified"],list(MODELS))
        self.assertEqual((r["requests"],r["deferred"],r["plays"],r["total_tokens"]),(2,1,0,500))
    def test_failure_holds_with_no_retry(self):
        r=queue_smoke("mock-key",lambda *a:b"private")
        self.assertEqual(r["status"],"QUEUE_VERIFICATION_HELD")
        self.assertEqual((r["requests"],r["deferred"],r["plays"]),(1,1,0))
        self.assertNotIn("private",str(r))
    def test_missing_key(self):
        self.assertEqual(queue_smoke("",lambda *a:self.fail("Unexpected call"))["requests"],0)
if __name__=="__main__":unittest.main()
