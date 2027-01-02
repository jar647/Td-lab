"""Per-market settlement gate: synthetic fingerprints, never live approvals."""
from dataclasses import replace
from datetime import datetime,timedelta,timezone
import unittest
from scripts.v2_settlement_scope import SettlementScope,PairRule

NOW=datetime(2027,1,1,15,tzinfo=timezone.utc)
def rule(book,market,over,under=None):
    return PairRule(book,market,"synthetic","synthetic",over,over if under is None else under,
                    NOW-timedelta(hours=1),NOW+timedelta(hours=1))

class MarketSettlementTests(unittest.TestCase):
    def test_market_specific_scope_and_asymmetric_pair(self):
        s=SettlementScope("audit-v1",(
            rule("hardrock","player_points","points-action"),rule("fanduel","player_points","points-action"),
            rule("draftkings","player_points","early-exit-void","points-action"),
            rule("hardrock","h2h","win-action"),rule("draftkings","h2h","win-action"),
            rule("betmgm","h2h","points-action"),
            rule("hardrock","player_rebounds","generic"),rule("pinnacle","player_rebounds","generic"),
        ),(("player_points","points-action"),("h2h","win-action")))
        self.assertEqual(s.approved(NOW),frozenset({("hardrock","player_points"),("fanduel","player_points"),
                                                       ("hardrock","h2h"),("draftkings","h2h")}))
        self.assertEqual(s.approved(NOW+timedelta(hours=1)),frozenset())
    def test_peer_never_approved_without_matching_target(self):
        s=SettlementScope("audit-v1",(rule("hardrock","h2h","other"),rule("draftkings","h2h","target")),
                          (("h2h","target"),))
        self.assertEqual(s.approved(NOW),frozenset())
        s=replace(s,rules=(replace(rule("hardrock","h2h","target"),valid_until=NOW),rule("draftkings","h2h","target")))
        self.assertEqual(s.approved(NOW),frozenset())
    def test_no_fallback_no_duplicate_or_unrecognized_market(self):
        rules=(rule("hardrock","h2h","audit-v1"),rule("draftkings","h2h","audit-v1"))
        self.assertEqual(SettlementScope("audit-v1",rules,()).approved(NOW),frozenset())
        for mapping in ((("h2h",""),),(("h2h","x"),("h2h","y")),(("not_nba","x"),),{"h2h":"x"}):
            with self.assertRaises(ValueError):SettlementScope("audit-v1",rules,mapping).approved(NOW)
    def test_bundle_id_bound_to_market_fingerprints(self):
        s=SettlementScope("audit-v1",(),(("h2h","g"),("player_points","p")))
        self.assertEqual(s.comparison_id(),replace(s,market_rules=tuple(reversed(s.market_rules))).comparison_id())
        self.assertNotEqual(s.comparison_id(),replace(s,market_rules=(("h2h","g"),("player_points","p2"))).comparison_id())
        self.assertNotEqual(s.comparison_id(),replace(s,market_rules=None).comparison_id())
        self.assertEqual(replace(s,market_rules=None).comparison_id(),"audit-v1")
