"""Synthetic offline operator regressions. Never writes to hosted Supabase."""
from copy import deepcopy
from datetime import timedelta
import unittest
from unittest.mock import patch
from scripts import v2_nba_aligned_capture as op
from scripts.v2_nba_private_receipts import compact,sha,StoreUnavailable
from scripts.v2_nba_player_crosswalk import build_crosswalk
from test_v2_nba_private_receipts import NOW,iso,receipt,metadata,proof,Fake


class AlignedCapture(unittest.TestCase):
    def setUp(self):
        at=iso(NOW-timedelta(minutes=1));tip=iso(NOW+timedelta(hours=3))
        game={"id":"999","home":"Home","away":"Away","date":tip,"status":"STATUS_SCHEDULED","season_type":2}
        feed={"source":"ESPN public NBA scoreboard/summary","generated_at":at,"games":[game]}
        roster={"source":"ESPN team rosters + ESPN Fantasy","generated_at":at,"teams":{},"players":{}}
        teams={}
        for i,team in enumerate(("Home","Away")):
            ids=[];starters=[]
            for j in range(5):
                mid=str(123+i*10+j);pid=str(100+i*10+j);name=f"{team} Player {j}"
                ids.append(mid);starters.append({"nba_id":pid,"name":name});roster["players"][mid]={"name":name,"team":team}
            roster["teams"][team]=ids;teams[team]={"status":"EXPECTED","starters":starters,"roster":[]}
        context={"generated_at":at,"sources":{"lineups":{"status":"ok","retrieved_at":at,
            "url":"https://stats.nba.com/js/data/leaders/00_daily_lineups_20270101.json"}},
            "games":{"999":{"nba_game_id":"0022600486","tipoff":tip,"observed_at":at,"teams":teams}}}
        injuries={"generated_at":at,"source":"ESPN","status":"ok","injuries":[]}
        self.args=(feed,injuries,roster,context,"999")
        crosswalk,_=build_crosswalk(feed,roster,context,"999",NOW)
        r=receipt();r["started_at"]=r["completed_at"]=iso(NOW);r["input_times"]={k:at for k in ("games","injuries","rosters")}
        r["players"][0]={**crosswalk["players"][0],"participation":r["players"][0]["participation"],"markets":r["players"][0]["markets"]}
        r["digest"]=sha(compact({k:v for k,v in r.items() if k!="digest"}));self.r=r
        self.git={"head_sha":"a"*40,"rest_proof":proof()}
        self.catalog={"observed_at":iso(NOW),"aligned_schema":{"status":"ALIGNED_SCHEMA_VERIFIED","table_present":True,
            "stamp_present":True,"permissions_verified":True,"promotion":False}}
        self.clock=lambda:NOW

    def diagnostic(self):return op.capture_diagnostic(*self.args,clock=self.clock)

    def test_private_receipt_validates_and_public_diagnostic_is_aggregate(self):
        with patch.object(op,"_bridge",return_value=self.r) as bridge:
            s=self.diagnostic()
        self.assertEqual(s["status"],"PRIVATE_ALIGNED_CAPTURE_READY")
        self.assertEqual((s["identity_matches"],s["eligible_players"],s["draws"]),(10,1,100000))
        self.assertEqual(s["db_writes"],0);self.assertFalse(s["promotion"])
        self.assertNotIn("players",s);self.assertNotIn("digest",str(s));self.assertNotIn("Home",str(s))
        self.assertEqual(set(bridge.call_args.args[0]),{"game","feed","injuries","roster","context","crosswalk"})

    def test_missing_source_outside_window_or_wrong_fixture_never_simulates(self):
        with patch.object(op,"_bridge") as bridge:
            self.args[3]["games"].clear();self.assertEqual(self.diagnostic()["status"],"HOLD_SOURCE_EVIDENCE")
            self.args[0]["games"][0]["date"]=iso(NOW+timedelta(hours=6))
            self.assertEqual(self.diagnostic()["status"],"HOLD_PREGAME_WINDOW");bridge.assert_not_called()

    def test_stale_injury_and_untrusted_fresher_availability_hold(self):
        with patch.object(op,"_bridge") as bridge:
            self.args[1]["status"]="unavailable";self.assertEqual(self.diagnostic()["status"],"HOLD_SOURCE_EVIDENCE")
            self.args[1]["status"]="ok";self.args[3]["availability"]={"generated_at":iso(NOW),"source":"unknown"}
            self.assertEqual(self.diagnostic()["status"],"HOLD_SOURCE_EVIDENCE");bridge.assert_not_called()

    def test_rehash_wrong_game_identity_clock_or_input_time_still_held(self):
        for mutate in (lambda r:r["fixture"].update(game_id="998"),lambda r:r["players"][0].update(name_key="wrong"),
                       lambda r:r.update(started_at=iso(NOW-timedelta(seconds=1))),
                       lambda r:r["input_times"].update(games=iso(NOW-timedelta(minutes=2)))):
            r=deepcopy(self.r);mutate(r);r["digest"]=sha(compact({k:v for k,v in r.items() if k!="digest"}))
            with patch.object(op,"_bridge",return_value=r):self.assertEqual(self.diagnostic()["status"],"HOLD_SIMULATION_OR_RECEIPT")

    def test_raw_bridge_failure_size_and_empty_eligibility(self):
        for status in ("HOLD_RECEIPT_SIZE","HOLD_NO_ELIGIBLE_PLAYERS"):
            with patch.object(op,"_bridge",side_effect=op.CaptureHeld(status)):
                self.assertEqual(self.diagnostic()["status"],status)
        # Actual Node process rejects a malformed payload, no fixture/receipt echo.
        with self.assertRaises(ValueError):op._bridge({"unexpected":"private test marker"})

    def test_oversized_receipt_returns_only_validated_size_counters(self):
        fields={"payload_bytes":2_000_000,"eligible_players":5,"market_vectors":30,"game_vector_bytes":100000,
            "participation_bytes":10000,"base_vector_bytes":1200000,"combined_vector_bytes":600000}
        self.assertEqual(op.size_diagnostic(compact(fields)),fields)
        with patch.object(op,"_bridge",side_effect=op.CaptureHeld("HOLD_RECEIPT_SIZE",fields)):
            s=self.diagnostic();self.assertEqual(s["payload_bytes"],2_000_000);self.assertEqual(s["db_writes"],0)
        for changed in ({"receipt":"private"},{"eligible_players":True},{"market_vectors":56},{"payload_bytes":1000}):
            with self.assertRaises(ValueError):op.size_diagnostic(compact({**fields,**changed}))

    def publish(self,transport,catalogs=None,remote=None,git=None):
        from unittest.mock import Mock
        factory=Mock(return_value=transport)
        loader=Mock(side_effect=catalogs if catalogs is not None else [self.catalog,self.catalog])
        with patch.object(op,"collect_github",return_value=self.git if git is None else git),\
             patch.object(op,"_branch_checkout",return_value="a"*40),\
             patch.object(op,"head",return_value=remote or "a"*40),\
             patch.object(op,"_bridge",return_value=self.r) as bridge:
            result=op.capture_and_publish(*self.args,api=lambda path:None,catalog_loader=loader,transport_factory=factory,clock=self.clock)
        return result,factory,bridge,loader

    def test_acknowledged_private_publication_one_write_no_odds_or_readback(self):
        transport=Fake([[metadata(self.r)]])
        (summary,e),factory,bridge,loader=self.publish(transport)
        self.assertEqual(summary["status"],"PRIVATE_ALIGNED_PUBLICATION_VERIFIED")
        self.assertEqual((summary["db_writes"],summary["db_reads"],summary["provider_requests"]),(1,0,0))
        self.assertEqual(e["publication"]["status"],"PRIVATE_PREGAME_PUBLICATION_VERIFIED")
        self.assertEqual(len(transport.calls),1);factory.assert_called_once();bridge.assert_called_once();self.assertEqual(loader.call_count,2)

    def test_failed_ci_stale_catalog_or_changed_head_never_writes(self):
        stale={**self.catalog,"observed_at":iso(NOW-timedelta(minutes=2))}
        for kw,expected in (({"catalogs":[stale]},"HOLD_RELEASE_OR_SCHEMA"),
                            ({"catalogs":[self.catalog,stale]},"HOLD_PRIVATE_PUBLICATION"),
                            ({"remote":"b"*40},"HOLD_PRIVATE_PUBLICATION"),
                            ({"git":{**self.git,"rest_proof":{**proof(),"proof_head_sha":"b"*40}}},"HOLD_RELEASE_OR_SCHEMA")):
            with self.subTest(kw=kw):
                t=Fake([]);(summary,e),factory,_,_=self.publish(t,**kw)
                self.assertEqual(summary["status"],expected);self.assertIsNone(e);factory.assert_not_called();self.assertEqual(t.calls,[])

    def test_ambiguous_or_denied_write_never_retries(self):
        for response in ([],StoreUnavailable("Private receipt HTTP 402")):
            t=Fake([response]);(summary,e),_,_,_=self.publish(t)
            self.assertEqual(summary["status"],"HOLD_PRIVATE_PUBLICATION");self.assertIsNone(e)
            self.assertEqual(summary["db_writes"],1);self.assertEqual(len(t.calls),1)


if __name__=="__main__":unittest.main()
