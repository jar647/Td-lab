import unittest
from datetime import datetime,timezone,timedelta
from scripts.v2_context_router import context_router
from scripts.v2_identity import Identity
from scripts.v2_market_contracts import Contract

class GameContextGuardTests(unittest.TestCase):
    def test_game_markets_fail_closed(self):
        now=datetime(2026,12,31,tzinfo=timezone.utc)
        for sport in ("NBA","NFL"):
            records=[Identity(sport,"event","1","game-a","fixture",now),Identity(sport,"player","game","42","fixture",now)]
            route=context_router(records,{}, {(sport,"1"):now+timedelta(hours=1)},now,{"fixture"})
            for market in ("h2h","spreads","totals"):
                with self.subTest(sport=sport,market=market):
                    c=Contract(sport,"1",market,"game",None,"full","fixture","over")
                    with self.assertRaisesRegex(ValueError,"Game context not verified"):
                        route(c)
