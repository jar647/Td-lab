import unittest
import datetime as dt
import json
import urllib.parse
from unittest.mock import patch
from tests.test_propline_forward_entries import eligible,event,quote,BOARD,NOW,START
from scripts.propline_forward_entries import make_entry
from scripts.propline_forward_grades import grade_entry,report,price_clv,clv_summary,collect_clv,ungraded_breakdown,catchup_grades
END=START+dt.timedelta(hours=3)
def fixture(grade="won"):
    return {**event(),"grades":[{"market":"player_reception_yds","player":"Player One Jr","side":"Over","line":49.5,"line_type":"alternate","grade":grade,"resolved_at":END.isoformat()}]}
def closing(**kwargs):
    return {"market":"player_reception_yds","player":"Player One Jr","side":"Over","line":49.5,"line_type":"alternate",
            "price":-135,"closing_at":(START-dt.timedelta(minutes=10)).isoformat(),
            "closing_last_seen_at":(START-dt.timedelta(minutes=2)).isoformat(),"is_stale":False,**kwargs}
class GradeTests(unittest.TestCase):
    def test_same_contract_clv_is_positive_for_better_entry(self):
        e=make_entry(eligible(),event(),[quote()],BOARD,NOW)[0]
        pair,reason=price_clv(e,event(closing=[closing()]))
        self.assertEqual(reason,"paired")
        self.assertAlmostEqual(pair["implied_delta"],135/235-115/215)
        self.assertAlmostEqual(pair["decimal_clv"],(1+100/115)/(1+100/135)-1)
        summary=report([e],[],{e["entry_key"]:pair})["groups"][0]["closing_line_value"]
        self.assertEqual(summary["matched_baseline"]["beat_close"],1)
        self.assertEqual(summary["positive_raw_estimated_ev"]["paired"],1)
    def test_different_contract_stale_poststart_and_ambiguous_close_excluded(self):
        e=make_entry(eligible(),event(),[quote()],BOARD,NOW)[0]
        for bad in (closing(line=50.5),closing(side="Under"),closing(line_type="main"),closing(is_stale=True),
                    closing(closing_last_seen_at=(START+dt.timedelta(minutes=1)).isoformat()),
                    closing(closing_at=(NOW-dt.timedelta(minutes=9)).isoformat(),closing_last_seen_at=(NOW-dt.timedelta(minutes=5)).isoformat()),
                    closing(closing_at=(START-dt.timedelta(minutes=50)).isoformat(),closing_last_seen_at=(START-dt.timedelta(minutes=40)).isoformat())):
            self.assertIsNone(price_clv(e,event(closing=[bad]))[0])
        self.assertEqual(price_clv(e,event(closing=[closing(),closing(price=-120)]))[1],"ambiguous_closing_price")
        self.assertIsNone(price_clv(e,event(provider_event_id="wrong",closing=[closing()]))[0])
    def test_equal_negative_and_game_weighted_clv(self):
        e=make_entry(eligible(),event(),[quote()],BOARD,NOW)[0]
        a=price_clv(e,event(closing=[closing(price=-115)]))[0]
        b=price_clv(e,event(closing=[closing(price=100)]))[0]
        c=price_clv(e,event(closing=[closing(price=-135)]))[0]
        summary=clv_summary([a,b,{**c,"game":"other"}])
        self.assertEqual((summary["beat_close"],summary["equal_close"],summary["worse_close"]),(1,1,1))
        self.assertEqual(summary["games"],2)
        self.assertAlmostEqual(summary["game_weighted_implied_delta_pp"],100*(b["implied_delta"]/2+c["implied_delta"])/2,places=4)
    def test_closing_read_uses_existing_history_only_and_no_future_entries(self):
        e=make_entry(eligible(),event(),[quote()],BOARD,NOW)[0]
        class Store:
            calls=0
            def _request(self,path):
                self.calls+=1
                self.assert_history(path)
                return [event(closing=[closing()])]
            def assert_history(self,path):
                assert path.startswith("prop_shop_odds_history_events?")
        s=Store()
        self.assertEqual(collect_clv(s,[e],NOW),({},{}))
        pairs,counts=collect_clv(s,[e],END)
        self.assertEqual(s.calls,1)
        self.assertEqual(counts,{"paired":1})
        self.assertEqual(set(pairs),{e["entry_key"]})
    def test_first_quote_grade_and_real_entry_price_metrics(self):
        row=eligible();row["outcome"]={"status":"win"}
        entry=make_entry(row,event(),[quote()],BOARD,NOW)[0]
        receipt,reason=grade_entry(entry,row,fixture(),END+dt.timedelta(minutes=1))
        self.assertEqual(reason,"verified")
        x=report([entry],[receipt])["groups"][0]
        self.assertEqual(x["graded"],1)
        self.assertAlmostEqual(x["matched_baseline"]["entry_price_roi"],100/115,places=4)
        self.assertEqual(x["calibration_holdout"]["promote"],False)
    def test_no_grade_if_disagreement_or_after_now(self):
        row=eligible();row["outcome"]={"status":"loss"}
        entry=make_entry(row,event(),[quote()],BOARD,NOW)[0]
        self.assertEqual(grade_entry(entry,row,fixture(),END+dt.timedelta(minutes=1))[1],"provider_grade_disagrees_with_forecast")
        self.assertIsNone(grade_entry(entry,row,fixture(),START+dt.timedelta(minutes=1))[0])
        self.assertIsNone(grade_entry(entry,None,fixture(),END+dt.timedelta(minutes=1))[0])
        self.assertEqual(grade_entry(entry,row,fixture("void"),END+dt.timedelta(minutes=1))[1],"provider_void")
    def test_ungraded_reasons_are_split(self):
        row=eligible();row["outcome"]={"status":"win"}
        entry=make_entry(row,event(),[quote()],BOARD,NOW)[0]
        missing=fixture();missing["grades"][0]["player"]="Different Player"
        self.assertEqual(grade_entry(entry,row,missing,END+dt.timedelta(minutes=1))[1],"no_matching_grade_outcome")
        multiple=fixture();multiple["grades"].append({**multiple["grades"][0],"grade":"lost"})
        self.assertEqual(grade_entry(entry,row,multiple,END+dt.timedelta(minutes=1))[1],"multiple_different_grades")
        bad_time=fixture();bad_time["grades"][0]["resolved_at"]=None
        self.assertEqual(grade_entry(entry,row,bad_time,END+dt.timedelta(minutes=1))[1],"bad_or_missing_resolved_at")
        early=fixture();early["grades"][0]["resolved_at"]=(START-dt.timedelta(minutes=1)).isoformat()
        self.assertEqual(grade_entry(entry,row,early,END+dt.timedelta(minutes=1))[1],"bad_or_missing_resolved_at")
        row["outcome"]={"status":"loss"}
        self.assertEqual(grade_entry(entry,row,fixture(),END+dt.timedelta(minutes=1))[1],"provider_grade_disagrees_with_forecast")
        self.assertEqual(grade_entry(entry,row,fixture("void"),END+dt.timedelta(minutes=1))[1],"provider_void")
    def test_ungraded_breakdown_is_aggregate_and_private(self):
        rows=[
            ({"sport":"NBA","model_version":"m1","market":"points","player_name":"Secret Name","american_odds":-150},"no_matching_grade_outcome"),
            ({"sport":"NBA","model_version":"m1","market":"points"},"provider_void"),
            ({"sport":"NFL","model_version":"m2","market":"rec_yds"},"bad_or_missing_resolved_at"),
            ({"sport":"NFL","model_version":"m2","market":"rec_yds"},"multiple_different_grades"),
        ]
        breakdown=ungraded_breakdown(rows)
        self.assertEqual(breakdown["total"],4)
        self.assertEqual(breakdown["by_reason"],{"bad_or_missing_resolved_at":1,"multiple_different_grades":1,
                                                "no_matching_grade_outcome":1,"provider_void":1})
        self.assertEqual(breakdown["by_reason_group"],{"grade_disagreement_or_void":1,"missing_or_ambiguous_grade":3})
        self.assertEqual(breakdown["by_sport_model"]["NBA"]["m1"],{"no_matching_grade_outcome":1,"provider_void":1})
        self.assertEqual(breakdown["by_market"]["rec_yds"],{"bad_or_missing_resolved_at":1,"multiple_different_grades":1})
        text=json.dumps(breakdown)
        self.assertNotIn("Secret Name",text)
        self.assertNotIn("-150",text)
    def test_ungraded_not_counted_as_loss(self):
        e=make_entry(eligible(),event(),[quote()],BOARD,NOW)[0]
        g=report([e],[])["groups"][0]
        self.assertEqual(g["captured"],1);self.assertEqual(g["graded"],0)
        self.assertIsNone(g["matched_baseline"]["entry_price_roi"])
    def test_shadow_generated_entry_grades_from_provider_only(self):
        e=make_entry(eligible(),event(),[quote(side="Over",line_type="main")],BOARD,NOW)[0]
        e["model_version"]="shadow-mainline-nfl-v1"
        receipt,reason=grade_entry(e,None,fixture(),END+dt.timedelta(minutes=1))
        self.assertEqual(reason,"verified")
        self.assertEqual(receipt["grade"],"won")
        self.assertEqual(grade_entry(e,None,fixture("void"),END+dt.timedelta(minutes=1))[1],"provider_void")
    def test_catchup_queries_only_recent_entries_and_matching_receipts(self):
        row=eligible()
        row["outcome"]={"status":"win"}
        e=make_entry(row,event(),[quote()],BOARD,NOW)[0]
        now=END+dt.timedelta(minutes=1)
        calls=[]
        def pages(store,table,params,limit):
            calls.append((table,params))
            return [e] if len(calls)==1 else [{"entry_key":e["entry_key"]}]
        with patch("scripts.propline_forward_grades.read_pages",side_effect=pages):
            result=catchup_grades(object(),[row],now)
        self.assertEqual(result["pending_before"],0)
        self.assertEqual(len(calls),2)
        self.assertEqual(calls[0][1]["and"],"(tipoff.gte."+(now-dt.timedelta(hours=48)).isoformat()+",tipoff.lt."+now.isoformat()+")")
        self.assertEqual(calls[1][1]["select"],"entry_key")
        self.assertEqual(calls[1][1]["entry_key"],"in.("+json.dumps(e["entry_key"])+")")
    def test_catchup_empty_window_skips_receipt_reads(self):
        with patch("scripts.propline_forward_grades.read_pages",return_value=[]) as pages:
            result=catchup_grades(object(),[],END)
        self.assertEqual(result["new_grades"],0)
        self.assertEqual(pages.call_count,1)
if __name__=="__main__":unittest.main()
