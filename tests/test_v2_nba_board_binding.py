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
