import datetime as dt
import unittest
from scripts.propline_store import UTC
from scripts.propline_forward_entries import capture,make_entry,qualifying,entry_key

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
if __name__=="__main__":unittest.main()

