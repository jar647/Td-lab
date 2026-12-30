import unittest
from scripts.v2_market_pricing import decimal_odds, implied_probability, fair_two_way, expected_return, market_comparison

class V2PricingTests(unittest.TestCase):
    def test_odds(self):
        self.assertAlmostEqual(decimal_odds(-110), 1+100/110)
        self.assertAlmostEqual(implied_probability(150), .4)
    def test_vig(self):
        self.assertEqual(fair_two_way(-110,-110), (.5,.5))
        self.assertAlmostEqual(sum(fair_two_way(-150,130)), 1)
    def test_return(self):
        self.assertAlmostEqual(expected_return(100,.5),0)
        self.assertAlmostEqual(expected_return(100,.45,.1),0)
        self.assertAlmostEqual(expected_return(-110,.55),.05)
    def test_reference(self):
        result=market_comparison(110,[(-110,-110),(-120,100),(-100,-120)])
        self.assertAlmostEqual(result["conditional_probability"],.5)
        self.assertAlmostEqual(result["conditional_expected_return"],.05)
        self.assertEqual(result["reference_count"],3)
    def test_invalid(self):
        for value in (0,99,-99,float("nan"),float("inf"),True,"100"):
            with self.assertRaises(ValueError):
                decimal_odds(value)
        for win,push in ((-.1,0),(.9,.2),(.5,-.1)):
            with self.assertRaises(ValueError):
                expected_return(100,win,push)
        with self.assertRaises(ValueError):
            market_comparison(100,[])
