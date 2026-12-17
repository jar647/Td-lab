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

class PriorityTests(unittest.TestCase):
    def fixture(self,i,home="Los Angeles Rams",away="Dallas Cowboys",days=None):
        return {"id":str(i),"commence_time":(NOW-dt.timedelta(days=days if days is not None else i)).isoformat(),"status":"final","home_team":home,"away_team":away}
    def model(self,kind="game",**kw):
        r={"sport":"NFL","mode":"matchup-lineup","draws":100000,"forecast":{"basis":"simulated-score-v1"},
           "home_team":"LA","away_team":"DAL","starts_at":(NOW-dt.timedelta(days=4)).isoformat(),
           "captured_at":(NOW-dt.timedelta(days=5)).isoformat()}
        r.update(kw);return r
    def prop(self,**kw):
        r={"sport":"NFL","gameId":"2026_14_DAL_LA","playerId":"1","player":"Test Player",
           "market":"rec_yds","side":"over","line":40.5,"probability":.6,
           "modelVersion":"v1","eligible":True,"reviewRequired":False,"score":85,
           "startsAt":(NOW-dt.timedelta(days=4)).isoformat(),"capturedAt":(NOW-dt.timedelta(days=5)).isoformat()}
        r.update(kw);return r
    def test_targets_require_immutable_qualified_forecasts_and_union(self):
        from scripts.propline_history import build_targets
        target=build_targets({"records":[self.model(),self.model(draws=1000),self.model(captured_at=NOW.isoformat())]},[self.prop(),self.prop(score=20,gameId="2026_14_DAL_LAC")],{})
        self.assertEqual(len(target),1)
        self.assertEqual(next(iter(target.values())),{"game","prop"})
        self.assertEqual(build_targets({"records":[self.model(captured_at=NOW.isoformat())]},[self.prop(eligible=False)],{}),{})
    def test_priority_dual_match_then_preserves_expiring(self):
        from scripts.propline_history import build_targets
        rows=[self.fixture(i) for i in [1,2,4,5,29]]
        target=build_targets({"records":[self.model(),self.model(starts_at=(NOW-dt.timedelta(days=2)).isoformat())]},[self.prop()],{})
        self.assertEqual([r["id"] for r in choose_events(rows,set(),NOW,3,target,"football_nfl")],["29","4","2"])
    def test_ambiguous_fixture_or_known_event_does_not_boost(self):
        from scripts.propline_history import build_targets
        rows=[self.fixture(4),self.fixture(6,days=4),self.fixture(1),self.fixture(29)]
        target=build_targets({"records":[self.model()]},[],{})
        self.assertEqual([r["id"] for r in choose_events(rows,{"6"},NOW,2,target,"football_nfl")],["29","1"])
        rows=[self.fixture(4,home="Los Angeles Chargers"),self.fixture(1),self.fixture(29)]
        self.assertEqual([r["id"] for r in choose_events(rows,set(),NOW,2,target,"football_nfl")],["29","1"])
    def test_known_and_non_final_never_consume_target_slot(self):
        from scripts.propline_history import build_targets
        target=build_targets({"records":[self.model()]},[self.prop()],{})
        bad=self.fixture(4);bad["status"]="in_progress"
        rows=[bad,self.fixture(1),self.fixture(29)]
        self.assertEqual([r["id"] for r in choose_events(rows,{"1"},NOW,6,target,"football_nfl")],["29"])

if __name__=="__main__":unittest.main()
