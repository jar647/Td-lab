import datetime as dt
import json
from types import SimpleNamespace
import unittest
from scripts.v2_nba_board_binding import run,FIELDS,SPORT
NOW=dt.datetime.now(dt.timezone.utc)
class Store:
    def __init__(self,responses): self.responses=list(responses);self.calls=[]
    def _request(self,path): self.calls.append(path);return self.responses.pop(0)
def runner(*a,**k):
    x=json.loads(k["input"])
    if x.get("preflight"): out={"frozen":1,"pregame":1}
    else:
        c={k:0 for k in FIELDS};c.update(frozen=1,bound=1)
        out={"schema":"nba-private-board-binding-v1","coverage":c,"settlement_verified":False,"promotion":False,"private_price":-110}
    return SimpleNamespace(returncode=0,stdout=json.dumps(out))
class BoardBindingTest(unittest.TestCase):
    def test_stale_board_never_reads_chunks(self):
        s=Store([[{"sport":SPORT,"fetched_at":(NOW-dt.timedelta(minutes=6)).isoformat(),"quote_count":2}]])
        result=run(s,{},lambda:NOW,runner)
        self.assertEqual(result["status"],"BOARD_STALE_OR_INVALID")
        self.assertEqual(len(s.calls),1)
    def test_no_pregame_never_reads_board(self):
        s=Store([])
        result=run(s,{},lambda:NOW,lambda *a,**k:SimpleNamespace(returncode=0,stdout='{"frozen":1,"pregame":0}'))
        self.assertEqual(result["db_reads"],0);self.assertEqual(s.calls,[])
    def test_exact_generation_and_aggregate_only(self):
        s=Store([[{"sport":SPORT,"fetched_at":NOW.isoformat(),"quote_count":2}],[{"private":"sample"}]])
        result=run(s,{},lambda:NOW,runner)
        self.assertEqual(result["coverage"]["bound"],1)
        self.assertEqual(result["db_reads"],2)
        self.assertEqual(result["provider_requests"],0)
        self.assertNotIn("private_price",result)
        self.assertIn("fetched_at=eq.",s.calls[1]);self.assertIn("limit=8",s.calls[1])
    def test_unverified_receipt_no_read(self):
        s=Store([])
        with self.assertRaisesRegex(ValueError,"evaluation failed"):
            run(s,{},lambda:NOW,lambda *a,**k:SimpleNamespace(returncode=1,stdout="",stderr="secret"))
        self.assertEqual(s.calls,[])
    def test_chunk_limit_rejected(self):
        s=Store([[{"sport":SPORT,"fetched_at":NOW.isoformat(),"quote_count":1000}],*[ [{}]*8 for _ in range(4)],[{}]*5])
        result=run(s,{},lambda:NOW,runner)
        self.assertEqual(result["status"],"BOARD_CHUNK_LIMIT")
        self.assertEqual(result["db_reads"],6)

    def test_all_market_coverage_same_reads_and_no_private_output(self):
        from scripts.v2_nba_board_binding import GAME_MARKETS
        def market_runner(*a,**k):
            p=json.loads(k["input"])
            if p.get("preflight"): return runner(*a,**k)
            self.assertTrue(p["gameMarkets"]);self.assertFalse(p["persist"])
            c={k:0 for k in FIELDS if k!="frozen"};c["bound"]=1
            return SimpleNamespace(returncode=0,stdout=json.dumps({
                "schema":"nba-private-game-market-coverage-v1","frozen":1,
                "coverage":{m:dict(c) for m in GAME_MARKETS},"settlement_verified":False,
                "promotion":False,"private_prices":[-110]}))
        s=Store([[{"sport":SPORT,"fetched_at":NOW.isoformat(),"quote_count":6}],[{"private":"sample"}]])
        result=run(s,{},lambda:NOW,market_runner,game_markets=True)
        self.assertEqual(result["status"],"GAME_MARKET_COVERAGE_CHECKED")
        self.assertEqual(result["db_reads"],2);self.assertEqual(len(s.calls),2)
        for c in result["coverage"].values(): self.assertEqual(c["bound"],1)
        self.assertEqual(result["provider_requests"],0);self.assertEqual(result["db_writes"],0)
        self.assertNotIn("private_prices",result)
    def test_game_market_coverage_reconciliation_and_read_only(self):
        from scripts.v2_nba_board_binding import validate_game_market_report,GAME_MARKETS
        c={k:0 for k in FIELDS if k!="frozen"};c["bound"]=1
        p={"schema":"nba-private-game-market-coverage-v1","frozen":1,
           "coverage":{m:dict(c) for m in GAME_MARKETS},"promotion":False,"settlement_verified":False}
        p["coverage"]["totals"]["bound"]=0
        with self.assertRaisesRegex(ValueError,"Invalid game market coverage"): validate_game_market_report(p,1,2)
        s=Store([])
        with self.assertRaisesRegex(ValueError,"read-only"): run(s,{},lambda:NOW,runner,game_markets=True,persist_enabled=True)
        self.assertEqual(s.calls,[])
