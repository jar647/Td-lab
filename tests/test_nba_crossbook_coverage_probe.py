import datetime as dt
import unittest
from scripts.nba_crossbook_coverage_probe import summarize_history, sample, coverage, audit, UTC
KICK = dt.datetime(2026,12,25,23,tzinfo=UTC)
AT = "2026-12-25T22:00:00Z"
def book(key, line=20.5, flag=None, at=AT):
    snap={"recorded_at":at,"point":line,"price":-110}
    if flag: snap["line_type"]=flag
    return {"key":key,"markets":[{"key":"player_points","line_type":"main","outcomes":[
        {"name":side,"description":"Private player","snapshots":[snap.copy()]} for side in ("Over","Under")]}]}
class TestProbe(unittest.TestCase):
    def test_current_main_not_historical(self):
        r=summarize_history({"bookmakers":[book(k) for k in ("hardrock","fanduel","draftkings")]},KICK)
        self.assertEqual(r["same_contract_target_plus_two_any_time"],1)
        self.assertEqual(r["explicit_main_contract_target_plus_two_any_time"],0)
        self.assertNotIn("Private player",str(r))
        self.assertNotIn("-110",str(r))
    def test_explicit_main(self):
        r=summarize_history({"bookmakers":[book(k,flag="main") for k in ("hardrock","fanduel","draftkings")]},KICK)
        self.assertEqual(r["explicit_main_contract_target_plus_two_any_time"],1)
    def test_mismatch_and_post_tipoff(self):
        for b in (book("draftkings",line=21.5),book("draftkings",at=KICK.isoformat())):
            r=summarize_history({"bookmakers":[book("hardrock"),book("fanduel"),b]},KICK)
            self.assertEqual(r["same_contract_target_plus_two_any_time"],0)
    def test_ambiguous_and_unsynced_pairs(self):
        b=book("hardrock")
        b["markets"][0]["outcomes"][0]["snapshots"].append({"recorded_at":AT,"price":-120,"point":20.5})
        r=summarize_history({"bookmakers":[b]},KICK)
        self.assertEqual(r["books"]["hardrock"].get("same_timestamp_pairs",0),0)
    def test_redacted(self):
        self.assertEqual(summarize_history({"redacted":True},KICK),{"redacted":True})
    def test_coverage_allowlist(self):
        self.assertEqual(coverage({"sport_key":"basketball_nba","bookmakers":[
            {"key":"hardrock","props_start":"2026-11-01","secret":"private"},
            {"key":"unknown","props_start":"2026-11-01"}]}),{"hardrock":{"props_start":"2026-11-01"}})
    def test_sample_no_outcome_use(self):
        rows=[{"id":str(i),"status":"final","commence_time":(KICK-dt.timedelta(hours=i)).isoformat()} for i in range(8)]
        self.assertEqual(len(sample(rows,KICK+dt.timedelta(hours=1))),3)
    def test_budget(self):
        class API:
            calls=0
            def get(self,path,**params):
                self.calls+=1
                if path=="/coverage/history": return {"sport_key":"basketball_nba","bookmakers":[]}
                if path.endswith("scores"): return [{"id":str(i),"status":"final",
                    "commence_time":(KICK-dt.timedelta(hours=i)).isoformat()} for i in range(8)]
                return {"bookmakers":[]}
        a=API()
        self.assertEqual(audit(a,KICK+dt.timedelta(hours=1))["provider_requests"],5)
if __name__=="__main__":
    unittest.main()
