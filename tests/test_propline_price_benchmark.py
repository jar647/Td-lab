import unittest
import datetime as dt
from scripts.propline_price_benchmark import benchmark, pair, first_forecasts, candidate_identity, calibration_holdout
from scripts.propline_store import UTC

KICK=dt.datetime(2026,12,16,23,tzinfo=UTC)
def before(minutes):return (KICK-dt.timedelta(minutes=minutes)).isoformat()
def after(minutes):return (KICK+dt.timedelta(minutes=minutes)).isoformat()
def forecast(**extra):
    return {"sport":"NBA","gameId":"game","playerId":"player","player":"Player One Jr.","team":"Miami Heat","market":"points","side":"over","line":23.5,"score":86,"eligible":True,"reviewRequired":False,"probability":.6,"pushProbability":0,"startsAt":KICK.isoformat(),"capturedAt":before(60),"modelVersion":"test-model","outcome":{"status":"win"},**extra}
def event(**extra):
    base={"market":"player_points","player":"Player One Jr","side":"Over","line":23.5,"line_type":"main"}
    q={**base,"price":-110,"closing_at":before(20),"closing_last_seen_at":before(5),"is_stale":False}
    g={**base,"grade":"won","actual":27,"resolved_at":after(150)}
    return {"sport":"basketball_nba","provider_event_id":"event","home":"Miami Heat","away":"Boston Celtics","commence_time":KICK.isoformat(),"closing":[q],"grades":[g],**extra}
fixtures={"game":{"home":"Miami Heat","away":"Boston Celtics"}}
class Tests(unittest.TestCase):
    def test_real_pregame_and_exact_price_report(self):
        r=benchmark([forecast()], [event()], fixtures)
        group=r["groups"][0]
        self.assertEqual(group["matched_baseline"]["selections"],1)
        self.assertAlmostEqual(group["matched_baseline"]["closing_price_roi"],100/110,places=4)
        self.assertEqual(group["positive_estimated_ev"]["selections"],1)
    def test_hindsight_wrong_fixture_stale_wrong_player_and_grade_rejected(self):
        self.assertFalse(benchmark([forecast(capturedAt=after(1))],[event()],fixtures)["groups"])
        self.assertFalse(benchmark([forecast()],[event(home="Orlando Magic")],fixtures)["groups"])
        self.assertFalse(benchmark([forecast()],[event(),event()],fixtures)["groups"])
        for change in ({"closing_last_seen_at":before(90)},{"is_stale":True},{"player":"Player One"},{"line":24.5},{"closing_at":after(1)}):
            e=event();e["closing"][0].update(change)
            self.assertFalse(benchmark([forecast()],[e],fixtures)["groups"])
        self.assertFalse(benchmark([forecast(outcome={"status":"loss"})],[event()],fixtures)["groups"])
    def test_first_forecast_kept_and_duplicate_price_rejected(self):
        record=forecast(probability=.40)
        self.assertEqual(first_forecasts([forecast(capturedAt=before(10)),record])[0]["probability"],.40)
        e=event();e["closing"].append({**e["closing"][0],"price":-140})
        self.assertEqual(pair(record,e)[1],"ambiguous_price")
    def test_integer_selection_conversion_and_unsupported_market(self):
        self.assertEqual(candidate_identity(forecast(sport="NFL",market="recYards",line=50,side="at_least")),("rec_yds","playeronejr","over",49.5))
        self.assertEqual(candidate_identity(forecast(sport="NFL",market="passTDs",line=2,side="at_least")),("pass_tds","playeronejr","over",1.5))
        self.assertIsNone(candidate_identity(forecast(sport="NFL",market="rushRecYards",line=50,side="at_least")))
    def test_milestone_price_no_hindsight(self):
        e=event();e["closing"][0].update({"side":"24+ points","line":None,"line_type":"milestone"})
        e["grades"][0].update({"side":"24+ points","line":None,"line_type":"milestone"})
        self.assertEqual(pair(forecast(),e)[1],"paired")
    def test_no_profit_from_unresolved_or_void(self):
        for grade in ("void","push","lost"):
            e=event();e["grades"][0]["grade"]=grade
            self.assertIsNone(pair(forecast(),e)[0])
    def test_small_holdout_cannot_promote(self):
        result=benchmark([forecast()],[event()],fixtures)["groups"][0]["calibration_holdout"]
        self.assertEqual(result["status"],"INSUFFICIENT_GAME_COVERAGE")
        self.assertFalse(result["promote"])
    def test_game_balanced_holdout_uses_earlier_settlements_only(self):
        rows=[]
        for game in range(50):
            start=KICK+dt.timedelta(days=game)
            for i in range(10):
                rows.append({"game":str(game),"grade":"won" if i<5 else "lost","p":.8,"break_even":.55,"ev":.45,"profit":1 if i<5 else -1,"kickoff":start.isoformat(),"captured":(start-dt.timedelta(hours=1)).isoformat(),"resolved":(start+dt.timedelta(hours=2)).isoformat()})
        report=calibration_holdout(rows)
        self.assertEqual(report["status"],"HOLDOUT_DIAGNOSTIC_ONLY")
        self.assertLess(report["calibrated_brier_game_balanced"],report["raw_brier_game_balanced"])
        self.assertFalse(report["promote"])
        for r in rows[:400]:r["resolved"]=(KICK+dt.timedelta(days=49)).isoformat()
        self.assertEqual(calibration_holdout(rows)["status"],"INSUFFICIENT_GAME_COVERAGE")
if __name__=="__main__":unittest.main()
