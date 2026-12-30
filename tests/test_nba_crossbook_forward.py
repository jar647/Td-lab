import datetime as dt
import unittest
from scripts.nba_crossbook_forward import due_capture, parse_results, UTC, MAX_BYTES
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
if __name__=="__main__": unittest.main()
