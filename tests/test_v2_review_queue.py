import unittest
from scripts.v2_review_queue import review_queue
from scripts.v2_ai_budget import Budget

class QueueTests(unittest.TestCase):
    def slate(self):
        return {"status":"RESEARCH_ONLY","plays":[],"research_candidates":[{"contract":i,"decision":{"status":"PASS","expected_return":.1}} for i in range(3)]}
    def test_budget_and_order(self):
        calls=[]
        def reviewer(m,c):
            calls.append(c)
            return {"flags":["NO_ADDITIONAL_CONCERN"]}
        r=review_queue(self.slate(),Budget(12,200000),lambda c:c,reviewer)
        self.assertEqual(calls,[0,0])
        self.assertEqual(r["deferred"],2)
        self.assertEqual(r["plays"],[])
        self.assertEqual(r["reviewed"][0]["decision"]["status"],"PASS")
    def test_missing_context(self):
        def forbidden(*a): self.fail("No review without context")
        r=review_queue(self.slate(),Budget(12,200000),lambda c:None,forbidden)
        self.assertIn("AI_CONTEXT_UNAVAILABLE",r["reviewed"][0]["decision"]["reasons"])
    def test_no_budget(self):
        def forbidden(*a): self.fail("No budget")
        r=review_queue(self.slate(),Budget(10,200000),forbidden,forbidden)
        self.assertEqual(r["deferred"],3)
    def test_reject_live_slate(self):
        with self.assertRaises(ValueError):
            review_queue({"status":"LIVE","plays":[]},Budget(12,200000),None,None)
