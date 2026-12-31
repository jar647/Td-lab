import datetime as dt
import unittest
from scripts.nba_crossbook_forward import due_capture, parse_results, parse_archived_results, grade, UTC, MAX_BYTES
NOW=dt.datetime(2026,12,30,20,tzinfo=UTC)
TIP=NOW-dt.timedelta(hours=5)
START=(NOW+dt.timedelta(minutes=10)).isoformat()
WORK={"bytes":100,"capture_count_today":1,"last_capture":(NOW-dt.timedelta(minutes=10)).isoformat()}
def outcome(side="Over",res="won",actual=21,pid="nba:123"):
    return {"name":side,"point":20.5,"player_id":pid,"actual_value":actual,"resolution":res,"resolved_at":NOW.isoformat()}
def payload(*rows):
    return {"id":"123","sport_key":"basketball_nba","status":"final","bookmakers":[{"key":"hardrock","markets":[{"key":"player_points","outcomes":list(rows)}]}]}
class TestForward(unittest.TestCase):
    def test_due_and_limits(self):
        self.assertTrue(due_capture(WORK,[START],NOW))
        self.assertFalse(due_capture({**WORK,"bytes":MAX_BYTES},[START],NOW,True))
        self.assertFalse(due_capture({**WORK,"capture_count_today":24},[START],NOW))
        self.assertFalse(due_capture(WORK,[NOW.isoformat()],NOW,True))
    def test_broad_cadence(self):
        later=(NOW+dt.timedelta(hours=3)).isoformat()
        self.assertFalse(due_capture(WORK,[later],NOW))
        self.assertTrue(due_capture({**WORK,"last_capture":(NOW-dt.timedelta(hours=2)).isoformat()},[later],NOW))
    def test_no_repeat(self):
        self.assertFalse(due_capture({**WORK,"last_capture":NOW.isoformat()},[START],NOW,True))
    def test_exact_id_and_actual(self):
        result,report=parse_results(payload(outcome(),outcome("Under","lost")),"123",TIP,NOW,"r")
        self.assertEqual(len(result),1);self.assertEqual(result[0]["actual"],21)
        self.assertNotIn("nba:123",str(report))
    def test_conflicts_hold(self):
        for rows in [(outcome(),outcome(actual=22)),(outcome(),outcome(res="lost")),(outcome(),outcome(res="void"))]:
            self.assertEqual(parse_results(payload(*rows),"123",TIP,NOW,"r")[0],[])
    def test_no_name_fallback(self):
        self.assertEqual(parse_results(payload(outcome(pid=None)),"123",TIP,NOW,"r")[0],[])
    def test_final_event_required(self):
        data=payload(outcome())
        self.assertEqual(parse_results(data,"124",TIP,NOW,"r")[0],[])
        self.assertEqual(parse_results({**data,"status":"in_progress"},"123",TIP,NOW,"r")[0],[])
    def test_push(self):
        o={**outcome(actual=20,res="push"),"point":20}
        self.assertEqual(parse_results(payload(o),"123",TIP,NOW,"r")[0][0]["actual"],20)
def archive(*rows):
    return {"sport":"basketball_nba","provider_event_id":"123","commence_time":TIP.isoformat(),"retrieved_at":NOW.isoformat(),
            "graded_outcome_count":len(rows),"grades":list(rows)}

def archived_row(o=None):
    o=o or outcome()
    return {"market":"player_points","provider_player_id":o["player_id"],"identity_source":"provider_event_player_v1",
            "actual":o["actual_value"],"line":o["point"],"side":o["name"],"grade":o["resolution"],"resolved_at":o["resolved_at"]}

class ArchiveTests(unittest.TestCase):
    def test_verified_archive_reuses_exact_actual(self):
        rows,status=parse_archived_results(archive(archived_row()),"123",TIP,NOW,"r")
        self.assertEqual(status,"ARCHIVED_RESULTS_VALIDATED")
        self.assertEqual(rows[0]["actual"],21)
        self.assertEqual(rows[0]["player_id"],"nba:123")
    def test_no_legacy_or_wrong_fixture_or_future_evidence(self):
        good=archive(archived_row())
        for bad in (archive(dict(archived_row(),identity_source=None)),dict(good,provider_event_id="other"),
                    dict(good,commence_time=NOW.isoformat()),dict(good,graded_outcome_count=2),
                    dict(good,retrieved_at=(NOW+dt.timedelta(seconds=1)).isoformat())):
            self.assertEqual(parse_archived_results(bad,"123",TIP,NOW,"r")[0],[])
    def test_conflict_or_invalid_row_cannot_be_silently_ignored(self):
        for o in (outcome(res="void"),outcome(actual=22),dict(outcome(),actual_value=None)):
            data=archive(archived_row(),archived_row(o))
            self.assertEqual(parse_archived_results(data,"123",TIP,NOW,"r")[0],[])
        bad=dict(outcome(),resolved_at=(NOW+dt.timedelta(seconds=1)).isoformat())
        self.assertEqual(parse_results(payload(outcome(),bad),"123",TIP,NOW,"r")[0],[])
    def test_complete_archive_avoids_provider_call(self):
        class Store:
            def __init__(self): self.writes=[]
            def _request(self,path,data=None):
                if data is not None: self.writes.append((path,data));return []
                if path.startswith("prop_shop_odds_history_events?"):return [archive(archived_row())]
                if path.startswith("prop_shop_nba_crossbook_pairs?"):return [{"market":"player_points","player_id":"nba:123"}]
                raise AssertionError(path)
        class API:
            def get(self,*a,**k):raise AssertionError("Unexpected paid request")
        store=Store()
        report=grade(store,API(),{"event_id":"123","tipoff":TIP.isoformat()},lambda:NOW)
        self.assertEqual(report["source"],"VERIFIED_ARCHIVE")
        self.assertEqual(len(store.writes),2)
        self.assertEqual(store.writes[0][1][0]["actual"],21)
    def test_partial_archive_falls_back_once(self):
        class Store:
            def __init__(self): self.writes=[]
            def _request(self,path,data=None):
                if data is not None:self.writes.append(data);return []
                if path.startswith("prop_shop_odds_history_events?"):return [archive(archived_row())]
                return [{"market":"player_points","player_id":"nba:123"},{"market":"player_points","player_id":"nba:456"}]
        class API:
            calls=0
            def get(self,*a,**k):
                self.calls+=1
                return payload(outcome(),outcome(pid="nba:456"))
        api=API();store=Store()
        report=grade(store,api,{"event_id":"123","tipoff":TIP.isoformat()},lambda:NOW)
        self.assertEqual(report["source"],"DIRECT_PROVIDER")
        self.assertEqual(report["archive_status"],"ARCHIVE_PARTIAL_COVERAGE")
        self.assertEqual(api.calls,1)
        self.assertEqual(len(store.writes[0]),2)
if __name__=="__main__": unittest.main()
