import unittest
from scripts.v2_ai_budget import Budget,shortlist

class BudgetTests(unittest.TestCase):
    def test_cap(self):
        self.assertEqual(Budget(100,200000).capacity(),8)
    def test_request_reserve(self):
        self.assertEqual(Budget(12,200000).capacity(),1)
        self.assertEqual(Budget(10,200000).capacity(),0)
    def test_token_reserve(self):
        self.assertEqual(Budget(100,13000).capacity(),1)
        self.assertEqual(Budget(100,10000).capacity(),0)
    def test_incomplete_pair(self):
        self.assertEqual(Budget(11,200000).capacity(),0)
        self.assertEqual(Budget(100,12999).capacity(),0)
    def test_invalid(self):
        for b in (Budget(-1,100),Budget(100,100,tokens_per_review=0),Budget(True,100)):
            with self.assertRaises(ValueError):
                b.capacity()
    def test_order(self):
        self.assertEqual(shortlist(range(20),Budget(12,200000)),[0])
