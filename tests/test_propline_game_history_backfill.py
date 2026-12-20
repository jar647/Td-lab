import copy
import datetime as dt
import unittest
from scripts.propline_game_history_backfill import identity, discover_events, select_targets, backfill, make_entry, summarize, TABLE, VERSION
from scripts.propline_game_history_probe import historical_pairs
from tests.test_propline_game_benchmark import row,event
from tests.test_propline_game_history_probe import payload,spread,market,outcome
from scripts.propline_provider import stamp

def scheduled(i="1",**kw):
    r=row(game_id=i,**kw)
    return {**r,"key":"frozen-"+str(i),"engine_version":"engine-a","mode":"matchup-lineup",
            "home_team":r["home"],"away_team":r["away"],
            "forecast":{**r["forecast"],"basis":"simulated-score-v1"},
            "grade":{"graded_at":r["graded_at"],"actual":{"home":r["actual_home"],"away":r["actual_away"]}}}

def input_data():
    r=scheduled(); e=event()
    return {"records":[r]},[e]

class Store:
    def __init__(self):self.rows={}
    def _request(self,path,data=None,**kwargs):
        assert path==TABLE+"?on_conflict=entry_key&select=entry_key"
        assert kwargs=={"ignore_duplicates":True}
        saved=[]
        for entry in data:
            key=entry["entry_key"]
            if key not in self.rows:
                self.rows[key]={**entry,"retrieved_at":"2026-12-18T00:00:00Z"}
                saved.append({"entry_key":key})
        return saved

class API:
    def __init__(self,data=None):self.calls=0;self.data=data if data is not None else payload([spread(3)])
    def get(self,path,**kwargs):
        self.calls+=1
        assert path.endswith("/odds/history")
        assert kwargs["bookmakers"]=="hardrock"
        return self.data

class TestGameHistoryBackfill(unittest.TestCase):
    def test_scores_discovery_without_prop_archive(self):
        ledger,events=input_data()
        e=events[0]
        score={"id":"123","status":"final","home_team":e["home"],"away_team":e["away"],
               "commence_time":e["commence_time"],"scores":[{"score":"999"}]}
        class Scores:
            def __init__(self): self.calls=0
            def get(self,path,**kw):
                self.calls+=1
                assert kw=={"days_from":30}
                return [score, {**score,"id":"456","status":"in_progress"}] if path.endswith("football_nfl/scores") else []
        api=Scores(); now=stamp("2026-12-18T00:00:00Z")
        fixtures,discovered=discover_events(api,[],now)
        self.assertEqual((api.calls,discovered,len(fixtures)),(2,1,1))
        self.assertNotIn("scores",fixtures[0])
        selected=select_targets(ledger,fixtures,[])
        self.assertEqual(len(selected),1)
        self.assertEqual(selected[0][1]["provider_event_id"],"123")
        store=Store(); backfill(store,API(),selected)
        self.assertEqual(next(iter(store.rows.values()))["actual_home"],selected[0][0]["actual_home"])
        archive=[{**fixtures[0]}]
        self.assertEqual(discover_events(Scores(),archive,now)[1],0)
        with self.assertRaises(Exception):
            discover_events(Scores(),[{**archive[0],"home":"wrong team"}],now)
        # A second distinct provider ID for the same matchup stays ambiguous.
        duplicate,_=discover_events(Scores(),events,now)
        self.assertEqual(select_targets(ledger,duplicate,[]),[])

    def test_append_only_idempotent_no_requery_missing_market(self):
        ledger,events=input_data();store=Store();api=API()
        selected=select_targets(ledger,events,[])
        self.assertEqual(len(selected),1)
        out=backfill(store,api,selected)
        self.assertEqual(out["provider_requests"],1)
        self.assertEqual(out["counts"]["events_inserted"],1)
        self.assertEqual(out["counts"]["paired_spreads"],1)
        self.assertEqual(out["counts"]["missing_totals"],1)
        entry=next(iter(store.rows.values()))
        self.assertEqual(entry["entry_key"],identity("NFL","one"))
        self.assertEqual(entry["forecast_ref"],"frozen-1")
        self.assertIsNone(entry["total_ref"])
        self.assertNotIn("price",str(entry))
        second=select_targets(ledger,events,list(store.rows.values()))
        self.assertEqual(second,[])
        self.assertEqual(backfill(store,API(),second)["provider_requests"],0)
        # Provider identity changes cannot create a second attempt for same fixture.
        self.assertEqual(select_targets(ledger,[{**events[0],"provider_event_id":"new"}],list(store.rows.values())),[])
    def test_empty_history_saved_as_attempt_redacted_not_saved(self):
        ledger,events=input_data();store=Store();selected=select_targets(ledger,events,[])
        out=backfill(store,API({"bookmakers":[]}),selected)
        self.assertEqual(out["counts"]["missing_spreads"],1)
        self.assertEqual(select_targets(ledger,events,list(store.rows.values())),[])
        for data in ({"redacted":True},{"invalid":True}):
            store=Store()
            with self.assertRaises(Exception):
                backfill(store,API(data),selected)
            self.assertFalse(store.rows)
    def test_references_and_model_values_separate_from_prospective(self):
        ledger,events=input_data(); store=Store()
        backfill(store,API(),select_targets(ledger,events,[]))
        out=summarize(list(store.rows.values()))
        self.assertEqual(out["status"],"RETROSPECTIVE_REFERENCE_ONLY_NO_AUTOMATIC_PROMOTION")
        g=out["groups"][0]
        self.assertEqual(g["model_error"],1)
        self.assertEqual(g["historical_reference_error"],1)
        self.assertEqual(g["timing"],"near_forecast")
        self.assertEqual(g["direction_counts"],{"correct":1})
        self.assertEqual(g["margin_calibration_research"]["validation"]["status"],"RETROSPECTIVE_INSUFFICIENT_TRAINING")
        self.assertNotIn("spread_ref",str(out))
        self.assertNotIn("forecast_ref",str(out))
    def test_projection_stage_exact_immutable_forecast_join(self):
        ledger,events=input_data();store=Store()
        ledger["records"][0]["forecast"]["underlying_projection"]={"margin":2}
        backfill(store,API(),select_targets(ledger,events,[]))
        records=list(store.rows.values())
        g=summarize(records,ledger)["groups"][0]["projection_stage_diagnostic"]
        self.assertEqual(g["games"],1)
        self.assertEqual(g["direction_transitions"],{"underdog_to_favorite":1})
        self.assertEqual(g["mean_absolute_draw_shift"],3)
        wrong=copy.deepcopy(ledger)
        wrong["records"][0]["engine_version"]="changed"
        self.assertEqual(summarize(records,wrong)["groups"][0]["projection_stage_diagnostic"]["missing_stage"],1)
        self.assertEqual(summarize(records,{"records":ledger["records"]*2})["groups"][0]["projection_stage_diagnostic"]["games"],0)

    def test_groups_do_not_mix_engine_or_timing(self):
        ledger,events=input_data(); store=Store()
        backfill(store,API(),select_targets(ledger,events,[]))
        a=next(iter(store.rows.values()))
        b={**a,"entry_key":"other","engine_signature":"engine-b","spread_at":"2026-12-16T20:00:00Z"}
        out=summarize([a,b])
        self.assertEqual({(g["engine_signature"],g["timing"],g["games"]) for g in out["groups"]},
                         {("engine-a","near_forecast",1),("engine-b","later_pregame",1)})
        c={**b,"spread_at":"2026-12-17T02:01:00Z"}
        self.assertEqual(summarize([c])["coverage"]["invalid_snapshot_time"],1)
    def test_first_forecast_and_unique_match(self):
        ledger,events=input_data()
        later=copy.deepcopy(ledger["records"][0]);later["captured_at"]="2026-12-16T20:00:00Z";later["key"]="later"
        ledger["records"].append(later)
        self.assertEqual(select_targets(ledger,events,[])[0][0]["key"],"frozen-1")
        self.assertFalse(select_targets(ledger,events+[event(provider_event_id="ambiguous")],[]))
        self.assertFalse(select_targets(ledger,events,[],per_sport=0))

if __name__=="__main__":unittest.main()

