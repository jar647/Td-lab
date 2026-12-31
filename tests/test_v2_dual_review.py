import unittest
from scripts.v2_dual_review import dual_review, MODELS

class DualReviewTests(unittest.TestCase):
    def test_no_promotion(self):
        d={"status":"PASS","expected_return":.1}
        r=dual_review(d,{},lambda m,c:{"flags":["NO_ADDITIONAL_CONCERN"]})
        self.assertEqual(r["status"],"PASS")
        self.assertEqual(r["expected_return"],.1)
        self.assertEqual(set(r["ai_reviews"]),set(MODELS))
    def test_disagreement(self):
        r=dual_review({"status":"ELIGIBLE"},{},lambda m,c:{"flags":["INJURY_UNCERTAINTY" if m==MODELS[1] else "NO_ADDITIONAL_CONCERN"]})
        self.assertEqual(r["status"],"PASS")
        self.assertEqual(r["ai_flags"],["INJURY_UNCERTAINTY"])
    def test_failure(self):
        def fail(m,c): raise RuntimeError()
        r=dual_review({"status":"ELIGIBLE"},{},fail)
        self.assertEqual(r["status"],"PASS")
        self.assertIn("AI_REVIEW_UNAVAILABLE",r["reasons"])
    def test_invalid(self):
        r=dual_review({"status":"ELIGIBLE"},{},lambda m,c:{"flags":["invented"]})
        self.assertEqual(r["status"],"PASS")
    def test_agreement(self):
        r=dual_review({"status":"ELIGIBLE"},{},lambda m,c:{"flags":["NO_ADDITIONAL_CONCERN"]})
        self.assertEqual(r["status"],"ELIGIBLE")
