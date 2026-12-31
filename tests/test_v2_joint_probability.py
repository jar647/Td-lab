import unittest
from scripts.v2_joint_probability import estimate

class JointTests(unittest.TestCase):
    def test_positive_correlation(self):
        draws=[{"id":i,"outcomes":{"a":"win" if i<500 else "loss","b":"win" if i<500 else "loss"}} for i in range(1000)]
        r=estimate(("a","b"),draws)
        self.assertEqual(r["all_win_probability"],.5)
        self.assertLess(r["monte_carlo_lower_bound"],.5)
        self.assertFalse(r["validated"])
    def test_negative_correlation(self):
        draws=[{"id":i,"outcomes":{"a":"win" if i<500 else "loss","b":"loss" if i<500 else "win"}} for i in range(1000)]
        self.assertEqual(estimate(("a","b"),draws)["all_win_probability"],0)
    def test_duplicate(self):
        d={"id":1,"outcomes":{"a":"win","b":"win"}}
        with self.assertRaises(ValueError): estimate(("a","b"),[d,d],1)
    def test_missing(self):
        with self.assertRaises(ValueError): estimate(("a","b"),[{"id":1,"outcomes":{"a":"win"}}],1)
    def test_push(self):
        r=estimate(("a","b"),[{"id":1,"outcomes":{"a":"win","b":"push"}}],1)
        self.assertEqual(r["outcome_counts"][("win","push")],1)
    def test_small_sample(self):
        with self.assertRaises(ValueError): estimate(("a","b"),[])
