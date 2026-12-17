import copy
import unittest
from scripts.propline_game_benchmark import benchmark, first_rows, main_pair, matching_events, scheduled_rows, interactive_rows

START="2026-12-17T02:00:00Z"
CAPTURE="2026-12-16T19:00:00Z"
CLOSE="2026-12-17T01:59:00Z"
GRADE="2026-12-17T06:00:00Z"
def row(**kwargs):
    return {"sport":"NFL","cohort":"interactive","game_id":"1","model_version":"v1","draws":100000,
        "starts_at":START,"captured_at":CAPTURE,"graded_at":GRADE,"home":"LA","away":"DAL","actual_home":24,"actual_away":20,
        "forecast":{"margin":5,"total":45,"probabilities":{"home":.60,"away":.35,"tie":.05}},**kwargs}
def quote(market,side,line,price=-110,**kwargs):
    return {"market":market,"line_type":"main","side":side,"line":line,"price":price,
            "is_stale":False,"closing_at":CLOSE,"closing_last_seen_at":CLOSE,**kwargs}
def event(**kwargs):
    home="Los Angeles Rams";away="Dallas Cowboys"
    return {"sport":"football_nfl","provider_event_id":"one","home":home,"away":away,"commence_time":START,
            "closing":[quote("spreads",home,-3),quote("spreads",away,3),quote("totals","Over",43),quote("totals","Under",43),
                       quote("h2h",home,None,-150),quote("h2h",away,None,130)],**kwargs}
class TestGameBenchmark(unittest.TestCase):
    def test_paired_errors_and_correct_sign(self):
        g=benchmark([row()],[event()])["groups"][0]
        self.assertEqual(g["spreads"]["model_mae"],1)
        self.assertEqual(g["spreads"]["closing_market_mae"],1)
        self.assertEqual(g["totals"]["model_mae"],1)
        self.assertEqual(g["totals"]["closing_market_mae"],1)
        self.assertEqual(g["spreads"]["model_line_direction"],{"correct":1})
        self.assertEqual(g["moneyline"]["decided_games"],1)
    def test_main_rejects_incomplete_stale_alternate_and_after_start(self):
        for mutate in ({"is_stale":True},{"line_type":"alternate"},{"closing_at":"2026-12-17T02:01:00Z"},{"line":-2.5}):
            e=event();e["closing"][0].update(mutate)
            self.assertIsNone(main_pair(row(),e,"spreads"))
        e=event();e["closing"].append({**e["closing"][0],"price":-120})
        self.assertIsNone(main_pair(row(),e,"spreads"))
    def test_dedupe_and_pre_game(self):
        newer=row(captured_at="2026-12-17T01:00:00Z")
        late=row(game_id="2",captured_at=START)
        self.assertEqual(first_rows([newer,late,row()]),[row()])
        self.assertEqual(benchmark([newer,row()],[event()])["groups"][0]["eligible_unique_forecasts"],1)
    def test_fixture_exact_and_ambiguous(self):
        self.assertEqual(matching_events(row(),[event(home="Los Angeles Chargers")]),[])
        g=benchmark([row()],[event(),event(provider_event_id="two")])["groups"][0]
        self.assertEqual(g["coverage"]["no_unique_history_event"],1)
    def test_ties_and_pushes(self):
        g=benchmark([row(actual_home=23,actual_away=20)],[event()])["groups"][0]
        self.assertEqual(g["spreads"]["model_line_direction"],{"push":1})
        g=benchmark([row(actual_home=20,actual_away=20)],[event()])["groups"][0]
        self.assertEqual(g["moneyline"]["decided_games"],0)
    def test_cohorts_keep_distinct_and_historical_replays_excluded(self):
        r=row();r["cohort"]="scheduled_primary"
        self.assertEqual(len(benchmark([r,row()],[event()])["groups"]),2)
        self.assertEqual(list(scheduled_rows({"records":[{"mode":"historical-replay","forecast":{"basis":"simulated-score-v1"}}]})),[])
    def test_early_or_late_grade_excluded(self):
        self.assertFalse(first_rows([row(graded_at=CAPTURE),row(draws=1000)]))
    def test_closing_before_forecast_rejected(self):
        r=row(captured_at="2026-12-17T01:59:30Z")
        self.assertIsNone(main_pair(r,event(),"h2h"))
    def test_scheduled_and_interactive_shapes(self):
        r=row();r.update({"mode":"ui-strength","home_team":"LA","away_team":"DAL","grade":{"graded_at":GRADE,"actual":{"home":24,"away":20}}})
        r["forecast"]["basis"]="simulated-score-v1"
        self.assertEqual(len(first_rows(scheduled_rows({"records":[r]}))),1)
        f=row(id="id",source="interactive",tipoff=START);g={"forecast_id":"id","graded_at":GRADE,"actual_home":24,"actual_away":20}
        self.assertEqual(len(first_rows(interactive_rows([f],[g]))),1)
if __name__=="__main__":unittest.main()
