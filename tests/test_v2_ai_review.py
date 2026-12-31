import unittest
from scripts.v2_ai_review import apply_review,review_schema

class AIReviewTests(unittest.TestCase):
    def test_no_promotion(self):
        d={"status":"PASS","reasons":["UNVALIDATED"],"ev":.04}
        r=apply_review(d,{"flags":["NO_ADDITIONAL_CONCERN"]})
        self.assertEqual(r["status"],"PASS")
        self.assertEqual(r["ev"],.04)
        self.assertEqual(r["reasons"],d["reasons"])
    def test_uncertainty_veto(self):
        d={"status":"ELIGIBLE","reasons":[],"ev":.08}
        r=apply_review(d,{"flags":["ROLE_UNCERTAINTY"]})
        self.assertEqual(r["status"],"PASS")
        self.assertEqual(r["ev"],.08)
        self.assertEqual(d["status"],"ELIGIBLE")
    def test_reject_malformed(self):
        for payload in ({},{"flags":[]},{"flags":["UNKNOWN"]},{"flags":["ROLE_UNCERTAINTY"]*2},{"flags":["NO_ADDITIONAL_CONCERN","ROLE_UNCERTAINTY"]},{"flags":["NO_ADDITIONAL_CONCERN"],"status":"PLAY"}):
            with self.subTest(payload=payload),self.assertRaises(ValueError):
                apply_review({"status":"PASS"},payload)
    def test_schema_closed(self):
        self.assertFalse(review_schema()["additionalProperties"])
