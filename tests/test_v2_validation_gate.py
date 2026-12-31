import unittest
from copy import deepcopy
from scripts.v2_validation_gate import screen

class ValidationTests(unittest.TestCase):
    def setUp(self):
        m={"selected":{"decisive":120,"stake":125,"closing_count":110,"roi":.05,"mean_fair_clv":.02},"all_common":{"brier":.2,"log_loss":.6}}
        self.r={"common":600,"opportunities":620,"models":{k:deepcopy(m) for k in ("v1","v2_math","v2_ai")}}
    def test_review_not_promotion(self):
        r=screen(self.r,"v2_math")
        self.assertEqual(r["status"],"REVIEW_REQUIRED")
        self.assertFalse(r["promotion"])
    def test_small_sample(self):
        self.r["common"]=50
        self.assertIn("INSUFFICIENT_COMMON_COVERAGE",screen(self.r,"v2_math")["reasons"])
    def test_negative_roi(self):
        self.r["models"]["v2_math"]["selected"]["roi"]=-.01
        self.assertIn("NONPOSITIVE_ROI",screen(self.r,"v2_math")["reasons"])
    def test_missing_closing(self):
        self.r["models"]["v2_math"]["selected"]["closing_count"]=0
        self.assertIn("INSUFFICIENT_CLOSING_COVERAGE",screen(self.r,"v2_math")["reasons"])
    def test_ai_baseline(self):
        self.r["models"]["v2_ai"]["all_common"]["brier"]=.3
        self.assertIn("NO_CALIBRATION_IMPROVEMENT_BRIER",screen(self.r,"v2_ai")["reasons"])
