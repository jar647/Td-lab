import datetime as dt
import unittest
from scripts.nba_crossbook_capture import normalize, summary, run, UTC
NOW=dt.datetime(2026,12,30,20,tzinfo=UTC)
SEEN=(NOW-dt.timedelta(minutes=1)).isoformat()
def entry(book="hardrock",flag="main",player="nba:123",line=20.5,seen=SEEN):
    return {"key":book,"markets":[{"key":"player_points","line_type":flag,"last_update":SEEN,
      "outcomes":[{"name":side,"player_id":player,"point":line,"price":-110,
                   "last_seen_at":seen,"line_type":flag} for side in ("Over","Under")]}]}
def board(*entries,tip=NOW+dt.timedelta(hours=2)):
    return [{"sport_key":"basketball_nba","id":"123","commence_time":tip.isoformat(),"bookmakers":list(entries)}]
class CaptureTests(unittest.TestCase):
    def test_crossbook_contract(self):
        r,_=normalize(board(entry(),entry("fanduel"),entry("draftkings")),NOW,"receipt")
        self.assertEqual(len(r),3)
        self.assertEqual(summary(r)["contracts_target_plus_two_in_capture"],1)
    def test_main_identity_freshness(self):
        for x in [entry(flag="alternate"),entry(player=None),entry(seen=(NOW-dt.timedelta(minutes=2)).isoformat()),entry(seen=(NOW+dt.timedelta(seconds=1)).isoformat())]:
            self.assertEqual(normalize(board(x),NOW,"receipt")[0],[])
    def test_exact_line_two_sides(self):
        x=entry(); x["markets"][0]["outcomes"][0]["point"]=21.5
        self.assertEqual(normalize(board(x),NOW,"receipt")[0],[])
    def test_ambiguous(self):
        x=entry(); x["markets"][0]["outcomes"].append({**x["markets"][0]["outcomes"][0],"price":-125})
        self.assertEqual(normalize(board(x),NOW,"receipt")[0],[])
    def test_not_post_or_near_tipoff(self):
        self.assertEqual(normalize(board(entry(),tip=NOW),NOW,"receipt")[0],[])
        self.assertEqual(normalize(board(entry(),tip=NOW+dt.timedelta(minutes=1)),NOW,"receipt")[0],[])
    def test_missing_side(self):
        x=entry();x["markets"][0]["outcomes"].pop()
        self.assertEqual(normalize(board(x),NOW,"receipt")[0],[])
    def test_no_raw_log_and_atomic_insert(self):
        class API:
            calls=0
            def get(self,path,**params):
                self.calls+=1
                return board(entry(),entry("fanduel"))
        class Store:
            rows=[]
            def _request(self,path,data=None):
                if data is not None:
                    self.rows=data
                    return None
                return [{"capture_id":r["capture_id"]} for r in self.rows]
        s=Store(); x=run(s,API(),lambda:NOW)
        self.assertEqual(x["status"],"PRIVATE_CAPTURE_VERIFIED")
        self.assertEqual(len(s.rows),2)
        self.assertNotIn("-110",str(x))
        self.assertNotIn("nba:123",str(x))
if __name__=="__main__":
    unittest.main()
