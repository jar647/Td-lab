import unittest

from scripts.betting_opportunity_score import (
    EV_CAP,
    WEIGHTS,
    ev_component,
    rank_research_candidates,
    research_score,
    should_outrank,
)


class BettingOpportunityScoreTests(unittest.TestCase):
    def test_weights_sum_to_one(self):
        self.assertAlmostEqual(sum(WEIGHTS.values()), 1.0, places=9)
        self.assertEqual(WEIGHTS["price_adj_ev"], 0.35)
        self.assertEqual(WEIGHTS["matchup_quality"], 0.20)

    def test_ev_component_cap_and_floor(self):
        self.assertEqual(ev_component(-0.05), 0.0)
        self.assertEqual(ev_component(0), 0.0)
        self.assertAlmostEqual(ev_component(0.10), 50.0)
        self.assertEqual(ev_component(0.20), 100.0)
        self.assertEqual(EV_CAP, 0.20)
        self.assertEqual(ev_component(0.50), 100.0)

    def test_unapproved_calibration_is_zero_and_cannot_be_supplied(self):
        score = research_score(estimated_ev=0.05, matchup_score=80)
        self.assertEqual(score["components"]["historical_calibration"], 0.0)
        self.assertEqual(score["components"]["projection_reliability"], 0.0)
        with self.assertRaises(ValueError):
            research_score(historical_calibration=50)
        approved = research_score(historical_calibration=50, calibration_approved=True)
        self.assertEqual(approved["components"]["historical_calibration"], 50.0)

    def test_83_matchup_with_value_outranks_96_without_value(self):
        with_value = research_score(estimated_ev=0.10, matchup_score=83)
        priced_correctly = research_score(estimated_ev=0.0, matchup_score=96)
        self.assertEqual(research_score(estimated_ev=0.10, matchup_score=83)["score"], with_value["score"])
        self.assertTrue(should_outrank(with_value, priced_correctly))
        self.assertGreater(with_value["score"], priced_correctly["score"])

    def test_ranking_only_reorders_qualified_priced_props(self):
        candidates = [
            {"id": "low-value", "qualified": True, "priced": True, "score": 48.0, "estimatedEv": 0.10},
            {"id": "high-matchup", "qualified": True, "priced": True, "score": 19.2, "estimatedEv": 0.0},
            {"id": "no-price", "qualified": True, "priced": False, "score": 90.0, "estimatedEv": None},
            {"id": "not-qualified", "qualified": False, "priced": True, "score": 95.0, "estimatedEv": 0.2},
        ]
        ranked = rank_research_candidates(candidates)
        self.assertEqual([item["id"] for item in ranked], ["low-value", "high-matchup"])

    def test_research_labels_not_validated(self):
        score = research_score(estimated_ev=0.05, matchup_score=80)
        self.assertFalse(score["calibrated"])
        self.assertFalse(score["validatedValue"])
        self.assertTrue(score["researchOnly"])


if __name__ == "__main__":
    unittest.main()
