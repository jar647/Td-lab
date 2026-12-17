import datetime as dt
import unittest
from scripts.propline_history import closing_rows, grade_rows, choose_events
from scripts.propline_store import UTC

NOW=dt.datetime(2026,12,17,15,tzinfo=UTC)
SPORT="basketball_nba"
KICK=NOW-dt.timedelta(days=1)
def payload(outcome):
    return {"status":"final","bookmakers":[{"key":"hardrock","markets":[{"key":"player_points","line_type":"main","outcomes":[outcome]}]}]}
class Tests(unittest.TestCase):
    def test_closing_before_kickoff_and_no_hindsight_open(self):
        q={"price":-115,"point":23.5,"name":"Over","description":"Test Player",
           "closing_at":(KICK-dt.timedelta(minutes=1)).isoformat(),
           "opening_at":(KICK-dt.timedelta(days=1)).isoformat(),"opening_price":-110}
        self.assertEqual(closing_rows(SPORT,payload(q),KICK)[0]["opening_price"],-110)
        q["opening_at"]=(KICK+dt.timedelta(seconds=1)).isoformat()
        self.assertIsNone(closing_rows(SPORT,payload(q),KICK)[0]["opening_price"])
        q["closing_at"]=(KICK+dt.timedelta(seconds=1)).isoformat()
        self.assertEqual(closing_rows(SPORT,payload(q),KICK),[])
    def test_grade_requires_final_and_postkickoff_timestamp(self):
        q={"resolution":"won","actual_value":26,"resolved_at":(KICK+dt.timedelta(hours=3)).isoformat()}
        self.assertEqual(grade_rows(SPORT,payload(q),KICK)[0]["actual"],26)
        data=payload(q);data["status"]="in_progress"
        self.assertFalse(grade_rows(SPORT,data,KICK))
        q["resolved_at"]=(KICK-dt.timedelta(days=1)).isoformat()
        self.assertFalse(grade_rows(SPORT,payload(q),KICK))
    def test_choose_recent_and_expiring_unseen_games(self):
        events=[{"id":str(i),"commence_time":(NOW-dt.timedelta(days=i)).isoformat(),"status":"final"} for i in [1,2,5,29,31]]
        self.assertEqual([e["id"] for e in choose_events(events,{"1"},NOW,2)],["29","2"])
if __name__=="__main__":unittest.main()
