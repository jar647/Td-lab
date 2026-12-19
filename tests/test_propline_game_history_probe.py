import unittest
from scripts.propline_game_history_probe import historical_pairs, audit
from tests.test_propline_game_benchmark import row,event

AT="2026-12-16T18:55:00Z"
LATER="2026-12-16T20:00:00Z"
def outcome(name,point,price=-110,at=AT):
    return {"name":name,"snapshots":[{"recorded_at":at,"point":point,"price":price}]}
def payload(markets):
    return {"bookmakers":[{"key":"hardrock","markets":markets}]}
def market(key,items,line_type="main"):
    return {"key":key,"line_type":line_type,"outcomes":items}
def spread(line,price=-110,at=AT,line_type="main"):
    return market("spreads",[outcome("Los Angeles Rams",-line,price,at),outcome("Dallas Cowboys",line,-110,at)],line_type)

class TestHistoryProbe(unittest.TestCase):
    def test_exact_pair_and_no_current_main_assumption(self):
        data=payload([spread(3,-180,line_type="main"),spread(5,line_type="alternate"),
            market("totals",[outcome("Over",45),outcome("Under",45)]),
            market("h2h",[outcome("Los Angeles Rams",None,-150),outcome("Dallas Cowboys",None,130)])])
        p=historical_pairs(row(),event(),data)
        self.assertEqual(p["spreads"]["value"],5)
        self.assertEqual(p["spreads"]["timing"],"near_forecast")
        self.assertEqual(p["totals"]["value"],45)
        self.assertGreater(p["h2h"]["value"],.5)
    def test_reject_unsynchronized_conflicting_tied_and_postgame(self):
        a=spread(3);a["outcomes"][1]["snapshots"][0]["recorded_at"]="2026-12-16T18:55:01Z"
        self.assertFalse(historical_pairs(row(),event(),payload([a])))
        self.assertFalse(historical_pairs(row(),event(),payload([spread(3),spread(5)])))
        self.assertFalse(historical_pairs(row(),event(),payload([spread(3),spread(3,-150)])))
        self.assertFalse(historical_pairs(row(),event(),payload([spread(3,at="2026-12-17T02:01:00Z")])))
    def test_prefers_near_then_first_later_without_results(self):
        r=row()
        p=historical_pairs(r,event(),payload([spread(3,at=LATER),spread(4,at="2026-12-16T21:00:00Z")]))
        self.assertEqual(p["spreads"]["timing"],"later_pregame")
        self.assertEqual(p["spreads"]["value"],3)
        data=payload([spread(3,at=LATER),spread(4)])
        self.assertEqual(historical_pairs(r,event(),data)["spreads"]["value"],4)
        self.assertEqual(historical_pairs({**r,"actual_home":99},event(),data),historical_pairs(r,event(),data))
    def test_output_aggregate_and_bounded_request(self):
        class API:
            calls=0
            def get(self,path,**kwargs):
                self.calls+=1
                self.kwargs=kwargs
                self.path=path
                return payload([spread(3)])
        api=API(); out=audit(api,[(row(),event())])
        self.assertEqual(api.calls,1)
        self.assertTrue(api.path.endswith("/odds/history"))
        self.assertEqual(api.kwargs["bookmakers"],"hardrock")
        self.assertEqual(out["groups"][0]["model_error"],1)
        self.assertEqual(out["groups"][0]["historical_reference_error"],1)
        self.assertNotIn("Los Angeles",str(out))
        self.assertNotIn("price':",str(out))
if __name__=="__main__":unittest.main()
