import datetime as dt
import unittest
from scripts.propline_store import UTC
from scripts.propline_forward_entries import capture,capture_shadow_mainline,capture_shadow_generated,make_entry,qualifying,entry_key

NOW=dt.datetime(2026,12,17,18,tzinfo=UTC)
CAPTURE=NOW-dt.timedelta(minutes=8)
SEEN=NOW-dt.timedelta(minutes=3)
BOARD=NOW-dt.timedelta(minutes=2)
START=NOW+dt.timedelta(hours=3)
def row(**kwargs):
    return {"sport":"NFL","gameId":"2026_14_DAL_LA","playerId":"7","player":"Player One Jr.","modelVersion":"v1",
            "market":"rec_yds","side":"at_least","line":50,"probability":.60,"score":85,"eligible":True,"reviewRequired":False,
            "capturedAt":CAPTURE.isoformat(),"startsAt":START.isoformat(),**kwargs}
def event(**kwargs):
    return {"sport":"football_nfl","provider_event_id":"123","home":"Los Angeles Rams","away":"Dallas Cowboys","commence_time":START.isoformat(),"fetched_at":BOARD.isoformat(),**kwargs}
def quote(**kwargs):
    return {"provider_event_id":"123","provider_market":"player_reception_yds","player_name":"Player One Jr",
            "side":"Over","line":49.5,"line_type":"alternate","american_odds":-115,
            "observed_at":SEEN.isoformat(),"commence_time":START.isoformat(),**kwargs}
def eligible(r=None):
    return list(qualifying([r or row()],NOW))[0]
class FakeStore:
    def __init__(self,known=(),quotes=None):
        self.known=known;self.quotes=quotes or [quote()];self.writes=[]
    def _request(self,path,data=None,**kw):
        if data:
            assert kw.get("ignore_duplicates") is True
            self.writes.extend(data);return [{"entry_key":r["entry_key"]} for r in data]
        if path.startswith("prop_shop_odds_forward_entries?"):
            return [{"entry_key":k} for k in self.known]
        if path.startswith("prop_shop_odds_board_manifest?"):
            return [{"sport":"football_nfl","fetched_at":BOARD.isoformat(),"quote_count":len(self.quotes),"chunk_count":1}]
        if path.startswith("prop_shop_odds_board_chunks?"):
            if "chunk_index=eq.0" in path:
                return [event()]
            return [{"chunk_index":0,"markets":self.quotes,"quote_count":len(self.quotes)}]
        raise AssertionError(path)
class ForwardTests(unittest.TestCase):
    def test_actual_entry_is_exact_and_no_hindsight(self):
        e,reason=make_entry(eligible(),event(),[quote()],BOARD,NOW)
        self.assertEqual(reason,"matched");self.assertEqual(e["line"],49.5)
        self.assertEqual(e["american_odds"],-115);self.assertEqual(e["push_probability"],0)
        self.assertEqual(e["forecast_at"],CAPTURE.isoformat())
        self.assertEqual(e["observed_at"],SEEN.isoformat())
        self.assertNotIn("recorded_at",e)
    def test_opposite_price_requires_exact_contemporaneous_pair(self):
        e,_=make_entry(eligible(),event(),[quote(),quote(side="Under",american_odds=105)],BOARD,NOW)
        self.assertEqual(e["opposite_american_odds"],105)
        self.assertEqual(e["opposite_observed_at"],SEEN.isoformat())
        for bad in (quote(side="Under",line=50.5),quote(side="Under",line_type="main"),
                    quote(side="Under",observed_at=(SEEN-dt.timedelta(minutes=3)).isoformat())):
            e,_=make_entry(eligible(),event(),[quote(),bad],BOARD,NOW)
            self.assertIsNone(e["opposite_american_odds"])
        e,_=make_entry(eligible(),event(),[quote(),quote(side="Under"),quote(side="Under",american_odds=110)],BOARD,NOW)
        self.assertIsNone(e["opposite_american_odds"])
    def test_stale_or_preforecast_or_wrong_selection_never_recorded(self):
        for bad in (quote(line=50.5),quote(player_name="Player One"),quote(side="Under"),
                    quote(observed_at=(CAPTURE-dt.timedelta(seconds=1)).isoformat()),
                    quote(observed_at=(NOW-dt.timedelta(minutes=17)).isoformat()),quote(provider_event_id="other")):
            self.assertIsNone(make_entry(eligible(),event(),[bad],BOARD,NOW)[0])
        self.assertIsNone(make_entry(eligible(),event(),[quote()],BOARD,START)[0])
    def test_match_integer_milestone_and_ambiguous_price(self):
        m=quote(line=None,side="50+ Receiving Yards",line_type="milestone",american_odds=100)
        self.assertEqual(make_entry(eligible(),event(),[m],BOARD,NOW)[0]["quote_line_type"],"milestone")
        self.assertEqual(make_entry(eligible(),event(),[quote(),quote(american_odds=-130)],BOARD,NOW)[1],"ambiguous_price")
    def test_only_qualified_and_unique_names(self):
        self.assertEqual(list(qualifying([row(eligible=False),row(score=10,playerId="8",player="Different Player")],NOW)),[])
        self.assertEqual(list(qualifying([row(),row(playerId="8")],NOW)),[])
    def test_capture_first_time_and_no_duplicate(self):
        s=FakeStore()
        report=capture(s,[row()],{},NOW)
        self.assertEqual(report["recorded"],1);self.assertEqual(len(s.writes),1)
        dup=FakeStore(known=[entry_key(eligible())]);r=capture(dup,[row()],{},NOW)
        self.assertEqual(r["previously_frozen"],1);self.assertEqual(dup.writes,[])
    def test_stale_writer_does_not_save(self):
        s=FakeStore()
        r=capture(s,[row()],{},NOW+dt.timedelta(minutes=20))
        self.assertEqual(s.writes,[])
    def main_pair(self):
        return [quote(side="Over",line_type="main"),quote(side="Under",line_type="main",american_odds=105)]
    def test_shadow_mainline_requires_exact_main_and_two_sided(self):
        s=FakeStore(quotes=self.main_pair())
        r=capture_shadow_mainline(s,[row()],{},NOW,dry_run=True)
        self.assertEqual(r["matched_mainline_two_sided"],1)
        self.assertEqual(r["would_record_mainline"],1)
        self.assertEqual(r["would_record_two_sided"],1)
        self.assertEqual(s.writes,[])
        s=FakeStore(quotes=self.main_pair())
        r=capture_shadow_mainline(s,[row()],{},NOW)
        self.assertEqual(r["recorded"],1)
        self.assertEqual(r["recorded_mainline"],1)
        self.assertEqual(r["recorded_two_sided"],1)
        self.assertEqual(s.writes[0]["quote_line_type"],"main")
        self.assertEqual(s.writes[0]["opposite_american_odds"],105)
    def test_shadow_mainline_skips_alt_milestone_and_missing_opposite(self):
        for quotes,key in (([quote()],"not_main_line"),
                           ([quote(line=None,side="50+ Receiving Yards",line_type="milestone",american_odds=100)],"not_main_line"),
                           ([quote(line_type="main")],"missing_main_opposite")):
            s=FakeStore(quotes=quotes)
            r=capture_shadow_mainline(s,[row()],{},NOW)
            self.assertEqual(s.writes,[])
            self.assertEqual(r.get(key),1)
    def test_shadow_mainline_does_not_reuse_wrong_line(self):
        s=FakeStore(quotes=[quote(line=50.5,line_type="main"),quote(side="Under",line=50.5,line_type="main",american_odds=105)])
        r=capture_shadow_mainline(s,[row()],{},NOW)
        self.assertEqual(s.writes,[])
        self.assertEqual(r["eligible_candidates"],1)
    def test_shadow_mainline_skips_existing_and_nonstandard_market(self):
        s=FakeStore(known=[entry_key(eligible())],quotes=self.main_pair())
        r=capture_shadow_mainline(s,[row()],{},NOW)
        self.assertEqual(r["previously_frozen"],1);self.assertEqual(s.writes,[])
        s=FakeStore(quotes=self.main_pair())
        r=capture_shadow_mainline(s,[row(market="anytime_td")],{},NOW)
        self.assertEqual(r["eligible_candidates"],0);self.assertEqual(s.writes,[])
    def generated(self):
        return {"sport":"NFL","gameId":"2026_14_DAL_LA","playerId":"7","player":"Player One Jr.",
            "modelVersion":"shadow-mainline-nfl-v1","market":"rec_yds","side":"over","line":49.5,
            "probability":.55,"pushProbability":0,"score":85,"eligible":True,"reviewRequired":False,
            "capturedAt":CAPTURE.isoformat(),"startsAt":START.isoformat(),"projection":52.0}
    def test_shadow_generated_capture_requires_main_two_sided_after_forecast(self):
        s=FakeStore(quotes=self.main_pair())
        r=capture_shadow_generated(s,[self.generated()],{},NOW)
        self.assertEqual(r["generated_forecasts"],1)
        self.assertEqual(r["matched_mainline_two_sided"],1)
        self.assertEqual(r["recorded"],1)
        self.assertEqual(r["recorded_mainline"],1)
        self.assertEqual(r["recorded_two_sided"],1)
        self.assertEqual(s.writes[0]["quote_line_type"],"main")
        self.assertEqual(s.writes[0]["opposite_american_odds"],105)
        for quotes,key in (([quote()],"not_main_line"),([quote(line_type="main")],"missing_main_opposite")):
            s=FakeStore(quotes=quotes)
            r=capture_shadow_generated(s,[self.generated()],{},NOW)
            self.assertEqual(s.writes,[])
            self.assertEqual(r.get(key),1)
    def test_shadow_generated_capture_rejects_preforecast_quote_and_wrong_prefix(self):
        stale=FakeStore(quotes=[quote(side="Over",line_type="main",observed_at=(CAPTURE-dt.timedelta(seconds=1)).isoformat()),
                                quote(side="Under",line_type="main",american_odds=105,observed_at=(CAPTURE-dt.timedelta(seconds=1)).isoformat())])
        r=capture_shadow_generated(stale,[self.generated()],{},NOW)
        self.assertEqual(stale.writes,[])
        self.assertEqual(r["no_fresh_exact_quote_after_forecast"],1)
        unsupported=dict(self.generated());unsupported["modelVersion"]="live-v1"
        ok=FakeStore(quotes=self.main_pair())
        r=capture_shadow_generated(ok,[unsupported],{},NOW)
        self.assertEqual(ok.writes,[])
        self.assertEqual(r["eligible_generated_forecasts"],0)
if __name__=="__main__":unittest.main()
