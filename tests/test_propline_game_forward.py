import copy
import datetime as dt
import unittest
from scripts.propline_game_forward import all_rows, eligible, make_pair, evaluate, capture, key
from tests.test_propline_game_benchmark import row, event
from scripts.propline_provider import stamp

NOW=stamp("2026-12-16T19:05:00Z")
OBS="2026-12-16T19:03:00Z"
FETCH="2026-12-16T19:04:00Z"

def fixture():
    r=row(forecast_ref="abc")
    e=event(fetched_at=FETCH)
    qs=[{"provider_event_id":e["provider_event_id"],"home":e["home"],"away":e["away"],
         "commence_time":e["commence_time"],"provider_market":q["market"],"line_type":q["line_type"],
         "side":q["side"],"line":q["line"],"american_odds":q["price"],"observed_at":OBS,
         "player_name":None} for q in e["closing"]]
    return r,e,qs

class TestGameForward(unittest.TestCase):
    def test_paired_markets_and_weights(self):
        r,e,q=fixture()
        entries=[make_pair(r,e,q,m,NOW) for m in ("spreads","totals","h2h")]
        self.assertTrue(all(entries))
        self.assertEqual(entries[0]["market_value"],3)
        self.assertEqual(entries[1]["market_value"],43)
        out=evaluate(entries,[r])
        g=next(x for x in out["groups"] if x["market"]=="spreads")
        self.assertEqual(g["errors_by_market_weight"],{"0":1.0,"0.25":0.5,"0.5":0.0,"1":1.0})
        self.assertEqual(out["status"],"NO_AUTOMATIC_PROMOTION")
        self.assertNotIn("first_price",str(out))
    def test_incomplete_ambiguous_and_wrong_fixture(self):
        r,e,q=fixture()
        for mutation in ({"line":-2.5},{"line_type":"alternate"},{"home":"Los Angeles Chargers"},
                         {"observed_at":"2026-12-16T18:45:00Z"},{"observed_at":"2026-12-16T19:06:00Z"},
                         {"provider_event_id":"different"}):
            items=copy.deepcopy(q); items[0].update(mutation)
            self.assertIsNone(make_pair(r,e,items,"spreads",NOW))
        self.assertIsNone(make_pair(r,e,q+[{**q[0],"american_odds":-130}],"spreads",NOW))
        self.assertIsNone(make_pair(r,e,q[1:],"spreads",NOW))
    def test_timing_and_first_forecast(self):
        r,e,q=fixture()
        self.assertIsNone(make_pair(r,e,q,"spreads",stamp(r["starts_at"])))
        older=row(forecast_ref="old",captured_at="2026-12-16T18:00:00Z")
        self.assertEqual(list(eligible([r,older],NOW)),[])
        self.assertEqual(list(eligible([r],NOW)),[r])
        self.assertEqual(list(eligible([{**r,"draws":2000}],NOW)),[])
        self.assertEqual(list(eligible([{**r,"captured_at":"2026-12-16T19:06:00Z"}],NOW)),[])
    def test_grade_integrity_and_ties(self):
        r,e,q=fixture();entry=make_pair(r,e,q,"h2h",NOW)
        self.assertEqual(evaluate([entry],[])["coverage"],{"awaiting_grade":1})
        self.assertEqual(evaluate([entry],[{**r,"actual_home":20}])["coverage"],{"tie_excluded":1})
        self.assertEqual(evaluate([entry],[{**r,"model_version":"other"}])["coverage"],{"grade_mismatch":1})
    def test_ungraded_interactive_and_scheduled(self):
        r,e,q=fixture(); i={**r,"source":"interactive","id":"abc","tipoff":r["starts_at"]}
        s={**r,"mode":"ui-strength","home_team":r["home"],"away_team":r["away"],"key":"scheduled",
           "forecast":{**r["forecast"],"basis":"simulated-score-v1"},"grade":None}
        items=list(all_rows({"records":[s]},[i],[]))
        self.assertEqual(len(list(eligible(items,NOW))),2)
    def test_capture_append_only_and_no_provider(self):
        r,e,q=fixture()
        class Store:
            def __init__(self):self.saved=[]
            def _request(self,path,data=None,**kwargs):
                if data is not None:
                    assert kwargs=={"ignore_duplicates":True}
                    self.saved.extend(data); return [{"entry_key":x["entry_key"]} for x in data]
                if path.startswith("prop_shop_game_forward_markets?"):return [{"entry_key":x["entry_key"]} for x in self.saved]
                if path.startswith("prop_shop_odds_board_manifest?"):
                    return [{"sport":e["sport"],"fetched_at":FETCH,"quote_count":len(q),"chunk_count":1}]
                if "chunk_index=eq.0" in path:
                    return [{k:e[k] for k in ("provider_event_id","home","away","commence_time")}]
                if path.startswith("prop_shop_odds_board_chunks?"):return [{"chunk_index":0,"quote_count":len(q),"markets":q}]
                raise AssertionError(path)
        store=Store()
        self.assertEqual(capture(store,[r],NOW)["recorded"],3)
        self.assertEqual(capture(store,[r],NOW)["previously_frozen"],1)
        self.assertEqual(len(store.saved),3)

if __name__=="__main__":unittest.main()
