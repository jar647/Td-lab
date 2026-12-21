import copy
import collections
import json
from types import SimpleNamespace
import datetime as dt
import unittest
from unittest.mock import patch
import subprocess
from scripts.propline_game_forward import all_rows, eligible, make_pair, evaluate, capture, freeze_assisted, key, timing, readiness, margin_research, margin_calibration_research, frozen_residual_margin, residual_margin_validation, projection_stage, projection_stage_summary, frozen_score_bias, score_bias_market_review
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
    def test_actual_deployed_nfl_assist_frozen_only_before_tip(self):
        script=r"""
const assert=require('node:assert/strict'),{freeze}=require('./scripts/propline_freeze_nfl_assist.cjs');
const now=Date.parse('2026-12-20T18:00:00Z'),future='2026-12-20T20:00:00Z',observed=new Date(now-1000).toISOString();
const model={sport:'NFL',id:'2026_15_A_B',date:future,scoreCandidate:{version:'opponent-score-ridge-v1',margin:3},lineupScenario:{available:true}};
const records=Array.from({length:420},(_,i)=>({season:2024+Math.floor(i/210),week:1+Math.floor(i%210/14),game_id:'sample-'+i,market_margin:2,candidate_margin:3,actual_margin:(i%9)-2}));
const entry={sport:'NFL',market:'spreads',cohort:'interactive',observed_at:observed,last_observed_at:observed,tipoff:future,forecast_at:observed,first_line:-2,first_price:-110,second_price:-110};
const audit={model_version:'opponent-score-ridge-v1',records};
const value=freeze({model,entry,now},audit,'a','b');
assert.ok(value);assert.equal(value.status,'RESEARCH_ONLY');assert.equal(value.as_of,new Date(now).toISOString());
assert.ok(Math.abs(value.homeCover+value.awayCover-1)<1e-9);
assert.equal(freeze({model,entry,now:Date.parse(future)},audit,'a','b'),null);
const scheduled=freeze({model,entry:{...entry,cohort:'scheduled_primary'},now},audit,'a','b');
assert.equal(scheduled.source,'SCHEDULED_FULL_SCALE_FORECAST_FORWARD_EXACT_QUOTE');
assert.equal(scheduled.margin,value.margin);
assert.equal(freeze({model,entry:{...entry,cohort:'scheduled_candidate'},now},audit,'a','b'),null);
assert.equal(freeze({model,entry:{...entry,cohort:'scheduled_primary'},now:Date.parse(future)},audit,'a','b'),null);
"""
        subprocess.run(["node","-e",script],check=True,timeout=10)

    def test_assisted_diagnostic_distinguishes_rejection_and_runner_failure(self):
        r,e,q=fixture()
        entry=make_pair(r,e,q,"spreads",NOW)
        diagnostic=collections.Counter()
        def never(*args,**kwargs):
            self.fail("An ineligible model must not invoke the runner")
        self.assertIsNone(freeze_assisted(r,entry,NOW,runner=never,diagnostics=diagnostic))
        r.update(source="interactive",replay_verified=True,lineup_available=True,
                 score_candidate={"version":"opponent-score-ridge-v1","margin":3})
        def broken(*args,**kwargs):
            raise subprocess.TimeoutExpired("node",10)
        self.assertIsNone(freeze_assisted(r,entry,NOW,runner=broken,diagnostics=diagnostic))
        self.assertIsNone(freeze_assisted(r,entry,NOW,runner=lambda *a,**kw:SimpleNamespace(stdout="null"),diagnostics=diagnostic))
        value={"status":"RESEARCH_ONLY","margin":3,"homeCover":.5,"awayCover":.5,"push":0,"expiresAt":int(NOW.timestamp()*1000)+1000}
        self.assertEqual(freeze_assisted(r,entry,NOW,runner=lambda *a,**kw:SimpleNamespace(stdout=json.dumps(value)),diagnostics=diagnostic),value)
        self.assertEqual(diagnostic,{"assisted_ineligible_model":1,"assisted_runner_error":1,"assisted_candidate_rejected":1})

    def test_scheduled_assist_requires_immutable_full_scale_context(self):
        r,e,q=fixture()
        r.update(cohort="scheduled_primary",mode="matchup-lineup")
        entry=make_pair(r,e,q,"spreads",NOW)
        diagnostic=collections.Counter()
        def never(*args,**kwargs):
            self.fail("No runner without trustworthy frozen context")
        self.assertIsNone(freeze_assisted(r,entry,NOW,runner=never,diagnostics=diagnostic))
        self.assertEqual(diagnostic["assisted_missing_frozen_context"],1)
        ctx={"version":"scheduled-nfl-assist-v1","frozen_at":r["captured_at"],
             "score_candidate":{"version":"opponent-score-ridge-v1","margin":3},"lineup_available":True}
        r["scheduled_assist_context"]=ctx
        value={"status":"RESEARCH_ONLY","margin":3,"homeCover":.5,"awayCover":.5,
               "push":0,"expiresAt":int(NOW.timestamp()*1000)+1000}
        def runner(*args,**kwargs):
            self.assertEqual(json.loads(kwargs["input"])["model"]["scoreCandidate"],ctx["score_candidate"])
            return SimpleNamespace(stdout=json.dumps(value))
        self.assertEqual(freeze_assisted(r,entry,NOW,runner=runner),value)
        for bad in ({**r,"draws":1000},{**r,"mode":"matchup"},
                    {**r,"scheduled_assist_context":{**ctx,"frozen_at":NOW.isoformat()}},
                    {**r,"scheduled_assist_context":{**ctx,"lineup_available":False}}):
            self.assertIsNone(freeze_assisted(bad,entry,NOW,runner=never))
        self.assertIsNone(freeze_assisted(r,{**entry,"cohort":"interactive"},NOW,runner=never))

    def test_projection_stage_pending_and_mirrored_direction(self):
        r,e,q=fixture()
        r["forecast"].update({"basis":"simulated-score-v1","underlying_projection":{"margin":2}})
        entry=make_pair(r,e,q,"spreads",NOW)
        g=evaluate([entry],[r])["groups"][0]["projection_stage_diagnostic"]
        self.assertEqual(g["games"],1)
        self.assertEqual(g["direction_transitions"],{"underdog_to_favorite":1})
        self.assertEqual(g["mean_absolute_draw_shift"],3)
        pending={**r,"graded_at":None}
        g=evaluate([entry],[pending])["groups"][0]["projection_stage_diagnostic"]
        self.assertEqual((g["games"],g["graded_games"]),(1,0))
        self.assertIsNone(g["input_margin_mae"])
        self.assertIsNone(projection_stage(r,9,3))
        mirror=projection_stage_summary([{"projection_stage":(-2,-5,-3,-4)},{}])
        self.assertEqual(mirror["direction_transitions"],{"underdog_to_favorite":1})
        self.assertEqual(mirror["missing_stage"],1)
        self.assertEqual(mirror["input_favorite_margin"],2)
        self.assertIsNone(projection_stage({**r,"draws":1000},5,3))
        self.assertIsNone(projection_stage({**r,"forecast":{"margin":5}},5,3))

    def test_paired_markets_and_weights(self):
        r,e,q=fixture()
        entries=[make_pair(r,e,q,m,NOW) for m in ("spreads","totals","h2h")]
        self.assertTrue(all(entries))
        self.assertEqual(entries[0]["market_value"],3)
        self.assertEqual(entries[1]["market_value"],43)
        out=evaluate(entries,[r])
        g=next(x for x in out["groups"] if x["market"]=="spreads")
        self.assertEqual(g["errors_by_market_weight"],{"0":1.0,"0.25":0.5,"0.5":0.0,"1":1.0})
        shadow=g["margin_scale_research"]
        self.assertEqual(shadow["variants"]["1"]["direction_counts"],{"favorite":1,"correct":1})
        self.assertEqual(shadow["variants"]["1.5"]["mae"],3.5)
        self.assertEqual(shadow["market_mae"],1.0)
        self.assertEqual(shadow["validation"]["status"],"INSUFFICIENT_TRAINING")
        calibration=g["margin_calibration_research"]
        self.assertEqual(calibration["candidates"][1]["mae"],.25)
        self.assertEqual(calibration["candidates"][0]["favorite_buckets"]["3-7"]["signed_error"],1)
        self.assertEqual(calibration["validation"]["status"],"INSUFFICIENT_TRAINING")
        self.assertEqual(out["status"],"NO_AUTOMATIC_PROMOTION")
        self.assertNotIn("first_price",str(out))
    def test_margin_direction_mirror_neutral_push_and_pending(self):
        samples=[]
        for model,market,actual in [(2,5,8),(-2,-5,-8),(2,3,3),(0,0,4),(2,3,6)]:
            samples.append({"margin_research":(model,market,actual),
                            "margin_loss":[abs(k*model-actual) for k in (1,1.5,2)]+[abs(market-actual)]})
        samples.append({"loss":None})
        report=margin_research(samples)
        self.assertEqual(report["variants"]["1"]["direction_counts"],
                         {"underdog":4,"incorrect":3,"push":1,"neutral_model":1})
        self.assertEqual(report["variants"]["1.5"]["direction_counts"],
                         {"underdog":2,"incorrect":2,"neutral_model":3})
        self.assertEqual(report["validation"]["status"],"INSUFFICIENT_TRAINING")
    def test_calibration_chronological_holdout(self):
        base=stamp("2026-01-01T00:00:00Z")
        samples=[]
        for i in range(80):
            day=base+dt.timedelta(days=i//4+(2 if i>=40 else 0))
            sign=1 if i%2==0 else -1
            samples.append({"id":str(i),"day":day.date().isoformat(),"recorded_at":day,
                            "graded_at":day+dt.timedelta(hours=6),
                            "margin_research":(8*sign,12*sign,6*sign)})
        train=margin_calibration_research(samples[:40])["validation"]
        self.assertEqual(train["candidate_calibration"],{"scale":.75,"market_weight":0})
        self.assertEqual(train["status"],"AWAITING_HOLDOUT")
        valid=margin_calibration_research(samples)["validation"]
        self.assertEqual(valid["status"],"READY_FOR_REVIEW")
        self.assertEqual(valid["holdout_errors"],{"independent":2,"candidate":0,"market":6})
        self.assertEqual(valid["holdout_direction"]["candidate"]["direction_counts"],{"underdog":40,"correct":40})
        self.assertEqual(valid["holdout_direction"]["candidate"]["favorite_buckets"]["10+"]["signed_error"],0)
        bad=[{**x,"margin_research":(x["margin_research"][0],x["margin_research"][1],x["margin_research"][0])} if i>=40 else x for i,x in enumerate(samples)]
        self.assertEqual(margin_calibration_research(bad)["validation"]["status"],"HOLDOUT_NOT_CONVINCING")
        pending=[{**x,"margin_research":None,"graded_at":None} if i==45 else x for i,x in enumerate(samples)]
        self.assertEqual(margin_calibration_research(pending)["validation"]["status"],"AWAITING_FIXED_HOLDOUT_RESULTS")
    def test_frozen_residual_candidate_matching_and_pending(self):
        r,e,q=fixture()
        r={**r,"mode":"matchup-lineup","cohort":"scheduled_primary","engine_version":"engine-1","group":"nfl-group","forecast":{**r["forecast"],"basis":"simulated-score-v1"},"margin_residual_shadow":{
            "version":"team-residual-margin-v1","status":"RESEARCH_ONLY","source_group":"nfl-group",
            "engine_version":"engine-1","model_version":r["model_version"],"source_mode":"matchup-lineup",
            "recorded_at":r["captured_at"],"training_cutoff":r["captured_at"],
            "training_games":35,"training_days":7,"margin":r["forecast"]["margin"]-1,
            "total":r["forecast"]["total"]}}
        entry={**make_pair(r,e,q,"spreads",NOW),"recorded_at":NOW.isoformat()}
        self.assertEqual(frozen_residual_margin(r,entry),r["forecast"]["margin"]-1)
        self.assertIsNone(frozen_residual_margin({**r,"mode":"matchup"},entry))
        matchup={**r,"mode":"matchup","group":"matchup-group","margin_residual_shadow":{**r["margin_residual_shadow"],"source_mode":"matchup","source_group":"matchup-group"}}
        self.assertEqual(frozen_residual_margin(matchup,entry),r["forecast"]["margin"]-1)
        result=evaluate([entry],[r])["groups"][0]["team_residual_research"]
        self.assertEqual(result["holdout_games"],1)
        self.assertEqual(result["holdout_graded"],1)
        pending={**r,"graded_at":None,"actual_home":None,"actual_away":None}
        result=evaluate([entry],[pending])["groups"][0]["team_residual_research"]
        self.assertEqual(result["holdout_games"],1)
        self.assertEqual(result["holdout_graded"],0)
        for changes in ({"training_cutoff":"2026-12-18T00:00:00Z"},{"training_games":29},
                        {"training_days":5},{"margin":r["forecast"]["margin"]+5},{"total":999}):
            self.assertIsNone(frozen_residual_margin({**r,"margin_residual_shadow":{**r["margin_residual_shadow"],**changes}},entry))
        self.assertIsNone(frozen_residual_margin({**r,"cohort":"interactive"},entry))
        self.assertIsNone(frozen_residual_margin(r,{**entry,"model_value":99}))

    def test_score_bias_uses_exact_frozen_candidate_and_market(self):
        r,e,q=fixture()
        r.update(mode="matchup-lineup",cohort="scheduled_primary",engine_version="engine-1",
                 group="NFL|matchup-lineup|engine-1|v1|100000|simulated-score-v1")
        r["forecast"].update(basis="simulated-score-v1",home=25,away=20)
        r["shadow"]={"method":"frozen-shrunk-score-bias-v1","training_games":35,
                     "home":24,"away":20,"margin":4,"total":44}
        entries=[{**make_pair(r,e,q,m,NOW),"recorded_at":NOW.isoformat()} for m in ("spreads","totals","h2h")]
        self.assertEqual(frozen_score_bias(r,entries[1]),44)
        out=evaluate(entries,[r])
        totals=next(x for x in out["groups"] if x["market"]=="totals")["score_bias_market_review"][0]
        self.assertEqual(totals["all_paired_mae"],{"independent":1,"candidate":0,"market":1})
        self.assertEqual(totals["status"],"AWAITING_FIXED_HOLDOUT")
        self.assertEqual(totals["source_group"],r["group"])
        pending={**r,"graded_at":None,"actual_home":None,"actual_away":None}
        review=evaluate(entries,[pending])["groups"]
        self.assertEqual(next(x for x in review if x["market"]=="totals")["score_bias_market_review"][0]["holdout_graded"],0)
        for change in ({"training_games":29},{"total":99},{"home":29},{"method":"reconstructed"}):
            self.assertIsNone(frozen_score_bias({**r,"shadow":{**r["shadow"],**change}},entries[1]))
        self.assertIsNone(frozen_score_bias({**r,"cohort":"interactive"},entries[1]))
        self.assertIsNone(frozen_score_bias({**r,"group":"other"},entries[1]))
        self.assertIsNone(frozen_score_bias(r,{**entries[1],"model_value":99}))
        self.assertIsNone(frozen_score_bias(r,{**entries[1],"recorded_at":r["starts_at"]}))
        self.assertIsNone(frozen_score_bias(r,entries[2]))

    def test_score_bias_market_gate_waits_and_rejects_market_loss(self):
        base=stamp("2026-01-01T00:00:00Z")
        samples=[]
        for i in range(40):
            t=base+dt.timedelta(days=i//4)
            samples.append({"id":str(i),"day":t.date().isoformat(),"recorded_at":t,"graded_at":t+dt.timedelta(hours=6),
                            "score_bias_candidate":44,"score_bias_loss":[4,1,3]})
        self.assertEqual(score_bias_market_review(samples[:39])["status"],"AWAITING_FIXED_HOLDOUT")
        self.assertEqual(score_bias_market_review(samples)["status"],"READY_FOR_MANUAL_REVIEW")
        pending=[{**x,"graded_at":None,"score_bias_loss":None} if i==3 else x for i,x in enumerate(samples)]
        extra=[{**x,"id":"later"+x["id"],"recorded_at":x["recorded_at"]+dt.timedelta(days=60),
                "graded_at":x["graded_at"]+dt.timedelta(days=60)} for x in samples]
        self.assertEqual(score_bias_market_review(pending+extra)["status"],"AWAITING_FIXED_HOLDOUT_RESULTS")
        bad=[{**x,"score_bias_loss":[4,2,1]} for x in samples]
        self.assertEqual(score_bias_market_review(bad)["status"],"HOLDOUT_NOT_CONVINCING")

    def test_team_residual_fixed_holdout_no_cherry_picking(self):
        base=stamp("2026-01-01T00:00:00Z")
        samples=[]
        for i in range(40):
            t=base+dt.timedelta(days=i//4)
            samples.append({"id":str(i),"day":t.date().isoformat(),"recorded_at":t,"graded_at":t+dt.timedelta(hours=6),
                "residual_candidate":8,"margin_research":(4,12,8),"residual_loss":[4,0,4]})
        self.assertEqual(residual_margin_validation(samples[:39])["status"],"AWAITING_FIXED_HOLDOUT")
        good=residual_margin_validation(samples)
        self.assertEqual(good["status"],"READY_FOR_MANUAL_REVIEW")
        self.assertEqual(good["holdout_errors"],{"independent":4.0,"candidate":0.0,"market":4.0})
        self.assertEqual(good["holdout_direction"]["independent"]["direction_counts"],{"underdog":40,"correct":40})
        pending=[{**x,"graded_at":None,"residual_loss":None} if i==3 else x for i,x in enumerate(samples)]
        extra=[{**x,"id":"later"+x["id"],"recorded_at":x["recorded_at"]+dt.timedelta(days=60)} for x in samples]
        self.assertEqual(residual_margin_validation(pending+extra)["status"],"AWAITING_FIXED_HOLDOUT_RESULTS")
        bad=[{**x,"residual_loss":[4,5,4]} for x in samples]
        self.assertEqual(residual_margin_validation(bad+extra)["status"],"HOLDOUT_NOT_CONVINCING")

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
        self.assertEqual(list(eligible([r,older],NOW)),[older])
        delayed=make_pair(older,e,q,"spreads",NOW)
        self.assertIsNotNone(delayed)
        self.assertEqual(timing(delayed),"later_pregame")
        self.assertEqual(timing(make_pair(r,e,q,"spreads",NOW)),"near_forecast")
        aged={**older,"captured_at":"2026-12-08T19:00:00Z"}
        self.assertEqual(list(eligible([aged],NOW)),[])
        self.assertIsNone(make_pair(aged,e,q,"spreads",NOW))
        self.assertEqual(list(eligible([r],NOW)),[r])
        self.assertEqual(list(eligible([{**r,"draws":2000}],NOW)),[])
        self.assertEqual(list(eligible([{**r,"captured_at":"2026-12-16T19:06:00Z"}],NOW)),[])
    def test_later_market_separate_from_near_forecast(self):
        r,e,q=fixture()
        near=make_pair(r,e,q,"spreads",NOW)
        later_row={**r,"forecast_ref":"late","game_id":"2","captured_at":"2026-12-15T19:00:00Z"}
        other={**e,"provider_event_id":"two"}
        other_quotes=[{**x,"provider_event_id":"two"} for x in q]
        later=make_pair(later_row,other,other_quotes,"spreads",NOW)
        out=evaluate([near,later],[r,later_row])
        self.assertEqual({x["timing"]:x["games"] for x in out["groups"]},
                         {"near_forecast":1,"later_pregame":1})
        self.assertEqual(out["groups"][0]["validation"]["status"],"INSUFFICIENT_TRAINING")
    def test_validation_requires_chronological_holdout_and_both_baselines(self):
        base=stamp("2026-01-01T00:00:00Z")
        samples=[]
        for i in range(80):
            game_day=base+dt.timedelta(days=i//4+(2 if i>=40 else 0))
            samples.append({"id":str(i),"day":game_day.date().isoformat(),
                            "recorded_at":game_day,"graded_at":game_day+dt.timedelta(hours=6),
                            "loss":[2.0,1.5,1.0,2.0]})
        self.assertEqual(readiness(samples[:39],"spreads")["status"],"INSUFFICIENT_TRAINING")
        self.assertEqual(readiness(samples[:40],"spreads")["status"],"AWAITING_HOLDOUT")
        self.assertEqual(readiness(samples,"spreads")["status"],"READY_FOR_REVIEW")
        scope=readiness(samples,"spreads")["evidence_scope"]
        self.assertFalse(scope["betting_edge_validated"])
        self.assertEqual(scope["independent_decisions_planning_targets_at_minus_110"]["55_percent"],2240)
        overlap=[{**x,"recorded_at":base} if i>=40 else x for i,x in enumerate(samples)]
        self.assertEqual(readiness(overlap,"spreads")["holdout_games"],0)
        bad=[{**x,"loss":[.5,1.5,1.0,2.0]} if i>=40 else x for i,x in enumerate(samples)]
        self.assertEqual(readiness(bad,"spreads")["status"],"HOLDOUT_NOT_CONVINCING")
        later_good=[{**x,"id":"extra"+x["id"],"recorded_at":x["recorded_at"]+dt.timedelta(days=60),
                     "graded_at":x["graded_at"]+dt.timedelta(days=60)} for x in samples[40:]]
        self.assertEqual(readiness(bad+later_good,"spreads"),readiness(bad,"spreads"))
        pending=[{**x,"loss":None,"graded_at":None} if i==45 else x for i,x in enumerate(samples)]
        self.assertEqual(readiness(pending+later_good,"spreads")["status"],"AWAITING_FIXED_HOLDOUT_RESULTS")
        tied=[{**x,"loss":None} if i==45 else x for i,x in enumerate(samples)]
        self.assertEqual(readiness(tied+later_good,"spreads")["status"],"FIXED_HOLDOUT_INSUFFICIENT_DECIDED_GAMES")
        no_training=[{**x,"loss":[.5,1.5,1.0,2.0]} for x in samples]
        self.assertEqual(readiness(no_training,"spreads")["status"],"NO_TRAINING_ADVANTAGE")
        clustered=[{**x,"day":"2026-01-01"} for x in samples]
        self.assertEqual(readiness(clustered,"spreads")["status"],"INSUFFICIENT_TRAINING")
    def test_grade_integrity_and_ties(self):
        r,e,q=fixture();entry=make_pair(r,e,q,"h2h",NOW)
        self.assertEqual(evaluate([entry],[])["coverage"],{"awaiting_grade":1})
        self.assertEqual(evaluate([entry],[{**r,"actual_home":20}])["coverage"],{"tie_excluded":1})
        self.assertEqual(evaluate([entry],[{**r,"model_version":"other"}])["coverage"],{"grade_mismatch":1})
    def test_ungraded_interactive_and_scheduled(self):
        r,e,q=fixture(); i={**r,"source":"interactive","id":"abc","tipoff":r["starts_at"]}
        s={**r,"mode":"ui-strength","home_team":r["home"],"away_team":r["away"],"key":"scheduled",
           "forecast":{**r["forecast"],"basis":"simulated-score-v1"},"grade":None}
        items=list(all_rows({"records":[s]},[{**i,"replay_verified":True}],[]))
        self.assertEqual(len(list(all_rows({"records":[]},[i,{**i,"replay_verified":False}],[]))),0)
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
        report=capture(store,[r],NOW)
        self.assertEqual(report["recorded"],3)
        self.assertEqual(report["assisted_opportunities"],1)
        self.assertEqual(report["assisted_ineligible_model"],1)
        self.assertEqual(report["assisted_frozen"],0)
        report=capture(store,[r],NOW)
        self.assertEqual(report["previously_frozen"],1)
        self.assertEqual(report["assisted_previously_frozen"],1)
        self.assertNotIn("assisted_ineligible_model",report)
        self.assertEqual(len(store.saved),3)
        scheduled={**r,"cohort":"scheduled_primary","mode":"matchup-lineup",
                   "forecast_ref":"scheduled","scheduled_assist_context":{
                       "version":"scheduled-nfl-assist-v1","frozen_at":r["captured_at"],
                       "score_candidate":{"version":"opponent-score-ridge-v1","margin":3},
                       "lineup_available":True}}
        value={"status":"RESEARCH_ONLY","margin":3,"homeCover":.5,"awayCover":.5,
               "push":0,"expiresAt":int(NOW.timestamp()*1000)+1000,
               "source":"SCHEDULED_FULL_SCALE_FORECAST_FORWARD_EXACT_QUOTE"}
        def freeze_with_fixture(row,entry,now,**kw):
            return freeze_assisted(row,entry,now,runner=lambda *a,**k:SimpleNamespace(stdout=json.dumps(value)),**kw)
        with patch("scripts.propline_game_forward.freeze_assisted",side_effect=freeze_with_fixture):
            report=capture(store,[scheduled],NOW)
            self.assertEqual(report["assisted_frozen"],1)
            self.assertEqual(report["recorded"],3)
            self.assertEqual(len(store.saved),6)
            self.assertEqual(next(x for x in store.saved if x["cohort"]=="scheduled_primary" and x["market"]=="spreads")["odds_assisted"],value)
            self.assertEqual(capture(store,[scheduled],NOW)["assisted_previously_frozen"],1)
            self.assertEqual(len(store.saved),6)

if __name__=="__main__":unittest.main()



