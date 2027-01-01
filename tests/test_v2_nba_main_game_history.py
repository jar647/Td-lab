from copy import deepcopy
import unittest
from scripts.v2_nba_main_game_history import read_main_history,RPC
from scripts.propline_store import StoreUnavailable
from scripts.propline_game_benchmark import benchmark
from scripts.propline_historical_learning import historical_report
from tests.test_propline_game_benchmark import row,event,quote,START

class Store:
    def __init__(self,result):self.result=result;self.calls=[]
    def _request(self,path,data=None):
        self.calls.append((path,data))
        if isinstance(self.result,Exception):raise self.result
        return deepcopy(self.result)

def fixture():
    r=row(sport="NBA",home="Miami Heat",away="Boston Celtics",
          actual_home=108,actual_away=104,
          forecast={"margin":5,"total":215,"probabilities":{"home":.60,"away":.35,"tie":.05}})
    e=event(sport="basketball_nba",provider_event_id="1",home=r["home"],away=r["away"])
    e["closing"]=[quote("spreads",r["home"],-3),quote("spreads",r["away"],3),
                  quote("totals","Over",213),quote("totals","Under",213),
                  quote("h2h",r["home"],None,-150),quote("h2h",r["away"],None,130)]
    for q in e["closing"]:
        q.update(opening_at="2026-12-16T12:00:00Z",opening_price=q["price"],opening_line=q["line"])
    # Rows the engine cannot consume, plus an exact duplicate it must preserve.
    e["closing"].extend([quote("player_points","Over",24.5),quote("spreads",r["home"],-4,line_type="alternate"),deepcopy(e["closing"][0])])
    return r,e

class ProjectedHistoryTests(unittest.TestCase):
    def test_exact_same_benchmark_and_learning(self):
        r,e=fixture()
        p=[q for q in e["closing"] if q["market"] in ("h2h","spreads","totals") and q["line_type"]=="main"]
        s=Store([{k:e[k] for k in ("sport","provider_event_id","commence_time")}|{"closing":p}])
        projected={**e,"closing":read_main_history(s,e)}
        self.assertEqual(s.calls,[(RPC,{"p_event_id":"1"})])
        self.assertEqual(benchmark([r],[e]),benchmark([r],[projected]))
        self.assertEqual(historical_report([r],[e]),historical_report([r],[projected]))
        self.assertEqual(projected["closing"],p)
    def test_no_fallback_nfl_or_wrong_identity(self):
        _,e=fixture()
        for result in ([],StoreUnavailable("HTTP 404"),[{"sport":"football_nfl","provider_event_id":"1","commence_time":START,"closing":[]}],
                       [{"sport":"basketball_nba","provider_event_id":"2","commence_time":START,"closing":[]}],
                       [{"sport":"basketball_nba","provider_event_id":"1","commence_time":START,"closing":[{"market":"player_points","line_type":"main"}]}]):
            s=Store(result)
            with self.assertRaises(StoreUnavailable):read_main_history(s,e)
            self.assertEqual(len(s.calls),1)
        s=Store([])
        with self.assertRaises(StoreUnavailable):read_main_history(s,{**e,"sport":"football_nfl"})
        self.assertEqual(s.calls,[])
    def test_duplicate_conflicting_quotes_still_block(self):
        r,e=fixture();e["closing"].append({**e["closing"][0],"price":-125})
        p=[q for q in e["closing"] if q["market"] in ("h2h","spreads","totals") and q["line_type"]=="main"]
        s=Store([{k:e[k] for k in ("sport","provider_event_id","commence_time")}|{"closing":p}])
        reduced={**e,"closing":read_main_history(s,e)}
        self.assertEqual(benchmark([r],[e]),benchmark([r],[reduced]))
        self.assertEqual(benchmark([r],[reduced])["groups"][0]["spreads"]["games"],0)
