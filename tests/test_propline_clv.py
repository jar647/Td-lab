import unittest
from scripts.propline_clv import evaluate_props,evaluate_games,prop_close,prop_selection,clustered_evidence
from scripts.propline_provider import MARKETS
from scripts.propline_price_benchmark import SPORT
from scripts.propline_game_benchmark import implied

START="2026-12-20T20:00:00Z"
OBS="2026-12-20T18:00:00Z"
CLOSE="2026-12-20T19:55:00Z"
PROVIDER=next(k for k,v in MARKETS[SPORT["NBA"]].items() if v=="points")
def entry(**kw):
    return dict(entry_key="1",sport="NBA",game_id="g",model_version="m",player_id="p",player_name="Example Player",market="points",side="over",line=19.5,quote_line_type="main",provider_market=PROVIDER,provider_event_id="e",tipoff=START,observed_at=OBS,forecast_at=OBS,american_odds=-110,win_probability=.6,push_probability=0,**kw)
def quote(side="over",price=-120,**kw):
    return {**dict(market=PROVIDER,player="Example Player",side=side,line=19.5,line_type="main",price=price,closing_at=CLOSE,closing_last_seen_at=CLOSE,is_stale=False),**kw}
def event(quotes):
    return dict(sport=SPORT["NBA"],commence_time=START,closing=quotes,home="Boston Celtics",away="Miami Heat")
class CLV(unittest.TestCase):
    def test_positive_price_clv_and_roi(self):
        e=entry(); r=evaluate_props([e],{"1":"won"},{(SPORT["NBA"],"e"):event([quote(),quote("under",100)])})[0]
        self.assertAlmostEqual(r["mean_price_clv_probability_points"],100*(implied(-120)-implied(-110)))
        self.assertEqual(r["same_line_price_clv_n"],1)
        self.assertEqual(r["no_vig_close_n"],1)
        self.assertAlmostEqual(r["hypothetical_flat_stake_roi_at_entry"],100/110)
    def test_entry_no_vig_comparison_uses_observed_counterprice(self):
        e={**entry(),"opposite_american_odds":100,"opposite_observed_at":OBS,"board_fetched_at":OBS}
        r=evaluate_props([e],{"1":"won"},{(SPORT["NBA"],"e"):event([quote(),quote("under",100)])})[0]
        fair_entry=implied(-110)/(implied(-110)+implied(100))
        fair_close=implied(-120)/(implied(-120)+implied(100))
        self.assertAlmostEqual(r["paired_entry_market_brier"],(fair_entry-1)**2)
        self.assertAlmostEqual(r["mean_no_vig_entry_to_close_pp"],100*(fair_close-fair_entry))
        self.assertEqual(r["paired_no_vig_entry_graded"],1)
    def test_reject_stale_late_earlier_moved_ambiguous(self):
        e=entry()
        for q in [quote(is_stale=True),quote(closing_at=OBS,closing_last_seen_at=OBS),quote(closing_at=START,closing_last_seen_at=START),quote(line=20.5),quote(line_type="alternate")]:
            self.assertIsNone(prop_close(e,event([q]),"over"))
        self.assertIsNone(prop_close(e,event([quote(),quote(price=-140)]),"over"))
        self.assertEqual(prop_close(e,event([quote(closing_last_seen_at=START)]),"over"),-120)
        self.assertIsNone(prop_close(e,event([quote(closing_last_seen_at="2026-12-20T20:01:00Z")]),"over"))
    def test_first_per_player_market_no_result_shopping(self):
        e=entry(); later={**e,"entry_key":"2","line":20.5,"observed_at":"2026-12-20T18:05:00Z"}
        self.assertEqual(prop_selection([later,e]),[e])
    def test_first_freeze_cannot_be_replaced_by_later_observed_earlier_forecast(self):
        e={**entry(),"recorded_at":"2026-12-20T18:01:00Z"}
        later={**e,"entry_key":"2","line":20.5,"recorded_at":"2026-12-20T18:10:00Z","forecast_at":"2026-12-20T17:59:00Z"}
        self.assertEqual(prop_selection([later,e]),[e])
    def test_counterprice_must_be_contemporaneous(self):
        e={**entry(),"opposite_american_odds":100,"opposite_observed_at":"2026-12-20T18:05:00Z","board_fetched_at":"2026-12-20T18:06:00Z"}
        r=evaluate_props([e],{"1":"won"},{})[0]
        self.assertEqual(r["paired_no_vig_entry_graded"],0)
    def test_cluster_size_not_quote_count(self):
        rows=[("g",str(p),1.0) for p in range(25) for _ in range(20)]
        v=clustered_evidence(rows)
        self.assertEqual(v["game"],{"clusters":1,"interval_95":None})
        self.assertEqual(v["player"],{"clusters":25,"interval_95":[1.0,1.0]})
    def test_spread_direction_and_matched_error(self):
        r=dict(sport="NBA",game_id="g",cohort="interactive",forecast_ref="ref",model_version="m",draws=100000,captured_at=OBS,starts_at=START,graded_at="2026-12-21T00:00:00Z",actual_home=110,actual_away=100,home="Boston Celtics",away="Miami Heat",forecast={"margin":8,"total":210,"probabilities":{"home":.7,"away":.3,"tie":0}})
        e=dict(entry_key="g",sport="NBA",game_id="g",cohort="interactive",forecast_ref="ref",model_version="m",forecast_at=OBS,forecast_start=START,tipoff=START,observed_at=OBS,market="spreads",model_value=8,market_value=5,provider_event_id="e",first_line=-5,first_price=-110,second_price=-110)
        a=quote(market="spreads",side=r["home"],line=-7,player=None); b=quote(market="spreads",side=r["away"],line=7,player=None)
        g=evaluate_games([e],[r],{(SPORT["NBA"],"e"):event([a,b])})[0]
        self.assertEqual(g["mean_directional_point_clv"],2)
        self.assertEqual(g["same_line_price_clv_n"],0)
        self.assertEqual(g["matched_errors"],{"independent":2,"entry_market":5,"closing_market":3})
    def test_scheduled_assisted_comparison_is_separate_and_source_checked(self):
        r=dict(sport="NFL",game_id="g",cohort="scheduled_primary",forecast_ref="ref",model_version="m",draws=100000,captured_at=OBS,starts_at=START,graded_at="2026-12-21T00:00:00Z",actual_home=24,actual_away=17,home="Dallas Cowboys",away="New York Giants",forecast={"margin":4,"total":41,"probabilities":{"home":.6,"away":.4,"tie":0}})
        e=dict(entry_key="g",sport="NFL",game_id="g",cohort="scheduled_primary",forecast_ref="ref",model_version="m",forecast_at=OBS,forecast_start=START,tipoff=START,observed_at=OBS,market="spreads",model_value=4,market_value=3,provider_event_id="e",first_line=-3,first_price=-110,second_price=-110)
        a=quote(market="spreads",side=r["home"],line=-3,player=None)
        b=quote(market="spreads",side=r["away"],line=3,player=None)
        events={(SPORT["NFL"],"e"):{**event([a,b]),"sport":SPORT["NFL"],"home":r["home"],"away":r["away"]}}
        e["odds_assisted"]={"source":"SCHEDULED_FULL_SCALE_FORECAST_FORWARD_EXACT_QUOTE","margin":5,"homeCover":.6}
        g=evaluate_games([e],[r],events)[0]
        self.assertEqual(g["assisted_matched_margin_games"],1)
        self.assertEqual(g["assisted_matched_margin_mae"],{"independent":3,"assisted":2,"entry_market":4,"closing_market":4})
        self.assertEqual(g["assisted_exact_close_cover_games"],1)
        e["odds_assisted"]["source"]="VERIFIED_FORECAST_FORWARD_EXACT_QUOTE"
        self.assertEqual(evaluate_games([e],[r],events)[0]["assisted_matched_margin_games"],0)
if __name__=="__main__":unittest.main()

