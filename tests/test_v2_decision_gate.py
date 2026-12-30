import unittest
from scripts.v2_decision_gate import evaluate

class DecisionGateTests(unittest.TestCase):
    def setUp(self):
        self.market=dict(reference_count=3,reference_low=.51,conditional_probability=.53,reference_high=.55)
    def test_default_pass(self):
        r=evaluate(110,self.market)
        self.assertEqual(r["status"],"PASS")
        self.assertTrue(r["research_candidate"])
        self.assertIn("MODEL_UNVALIDATED",r["reasons"])
        self.assertIn("SETTLEMENT_UNVERIFIED",r["reasons"])
    def test_synthetic_eligible(self):
        r=evaluate(110,self.market,settlement_verified=True,model_validated=True)
        self.assertEqual(r["status"],"ELIGIBLE")
        self.assertAlmostEqual(r["conditional_ev"],.113)
    def test_disagreement(self):
        r=evaluate(110,dict(self.market,reference_low=.45),settlement_verified=True,model_validated=True)
        self.assertEqual(r["status"],"PASS")
        self.assertIn("REFERENCE_DISAGREEMENT",r["reasons"])
    def test_insufficient_references(self):
        r=evaluate(110,dict(self.market,reference_count=2))
        self.assertFalse(r["research_candidate"])
    def test_small_edge(self):
        r=evaluate(-110,self.market)
        self.assertIn("BELOW_RESEARCH_THRESHOLD",r["reasons"])
    def test_invalid_range(self):
        with self.assertRaises(ValueError):
            evaluate(110,dict(self.market,reference_low=.9))
    def test_invalid_threshold(self):
        with self.assertRaises(ValueError):
            evaluate(110,self.market,min_edge=float("nan"))
