import unittest
from datetime import datetime,timezone,timedelta
from scripts.v2_context_router import context_router
from scripts.v2_identity import Identity
from scripts.v2_market_contracts import Contract
from nfl_live_injuries import INJURIES_URL

class GameRoutingTests(unittest.TestCase):
    def test_routes(self):
        now=datetime(2026,12,31,tzinfo=timezone.utc)
        start=now+timedelta(hours=1)
        t=now.isoformat()
        records=[Identity(s,"event","1","a","fixture",now) for s in ("NBA","NFL")]
        nba={"sources":{"lineups":{"status":"ok","retrieved_at":t}},"games":{"a":{"observed_at":t,"tipoff":start.isoformat(),"teams":{k:{"status":"EXPECTED","starters":[]} for k in ("A","B")}}}}
        nfl={"teams":{k:{"live_source":{"source":INJURIES_URL,"status":"ok","observed_at":t},"reports":[]} for k in ("A","B")},"fixtures":{"a":{"gameId":"a","start":start.isoformat(),"home":"A","away":"B"}}}
        route=context_router(records,{"NBA_GAME":nba,"NFL_GAME":nfl},{(s,"1"):start for s in ("NBA","NFL")},now,{"fixture"})
        for s in ("NBA","NFL"):
            c=Contract(s,"1","totals","game",None,"full","fixture","over")
            self.assertEqual(route(c)["lineup"],"uncertain" if s=="NBA" else "unknown")
