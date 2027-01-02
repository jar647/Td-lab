"""Offline one-shot workflow and metadata RPC policy regressions."""
from copy import deepcopy
from unittest import TestCase,mock
from scripts import v2_nba_live_aligned_capture as run
from scripts.propline_store import StoreUnavailable
from test_v2_nba_private_receipts import NOW,proof,Fake
from test_v2_nba_rest_probe_request import VALID

SHA="a"*40
REQ={**VALID,"mode":"dashboard_tables","aligned_game_id":"401910241"}
GIT={"head_sha":SHA,"rest_proof":proof()}
ROW={"head_sha":SHA,"run_attempt":1,"status":"completed","conclusion":"success"}
CAT={"aligned_schema":{"status":"ALIGNED_SCHEMA_VERIFIED","table_present":True,"stamp_present":True,"permissions_verified":True,"promotion":False},"observed_at":NOW.isoformat()}


class LiveAligned(TestCase):
    def wait(self,rows,*,guard=lambda:True,remote=SHA,git=GIT):
        api=mock.Mock(side_effect=[{"total_count":len(r),"workflow_runs":r} for r in rows]);sleep=mock.Mock()
        with mock.patch.object(run,"head",return_value=remote),mock.patch.object(run,"collect_github",return_value=git) as collect:
            result=run.wait_for_probe(api,SHA,guard,clock=lambda:NOW,sleep=sleep)
        return result,api,sleep,collect
    def test_bounded_pending_github_probe_then_success(self):
        result,api,sleep,collect=self.wait([[],[{**ROW,"status":"in_progress","conclusion":None}],[ROW]])
        self.assertEqual(result,GIT);self.assertEqual(api.call_count,3);self.assertEqual(sleep.call_count,2);collect.assert_called_once()
        self.assertIn("head_sha="+SHA,api.call_args.args[0])
    def test_failed_or_wrong_probe_never_retries(self):
        for row in ({**ROW,"conclusion":"failure"},{**ROW,"run_attempt":2},{**ROW,"head_sha":"b"*40}):
            result,api,sleep,collect=self.wait([[row]])
            self.assertIsNone(result);api.assert_called_once();sleep.assert_not_called();collect.assert_not_called()
        result,api,sleep,_=self.wait([[]],remote="b"*40);self.assertIsNone(result);api.assert_not_called();sleep.assert_not_called()
    def test_wait_limit_and_wrong_proof(self):
        r,api,sleep,_=self.wait([[]]*run.MAX_WAIT_CHECKS)
        self.assertIsNone(r);self.assertEqual(api.call_count,run.MAX_WAIT_CHECKS);self.assertEqual(sleep.call_count,run.MAX_WAIT_CHECKS-1)
        r,_,_,_=self.wait([[ROW]],git={**GIT,"rest_proof":{**proof(),"proof_head_sha":"b"*40}});self.assertIsNone(r)
    def test_catalog_reads_only_two_and_denial_latches(self):
        t=Fake([CAT,CAT]);c=run.Catalog(t,lambda:True)
        self.assertEqual(c(),CAT);self.assertEqual(c(),CAT)
        with self.assertRaises(StoreUnavailable):c()
        self.assertEqual(len(t.calls),2)
        self.assertTrue(all(p==run.CATALOG and d is None and cap==2048 for p,d,cap in t.calls))
        for error in (StoreUnavailable("HTTP 402"),{"unexpected":"raw data"}):
            t=Fake([error]);c=run.Catalog(t,lambda:True)
            for _ in range(2):
                with self.assertRaises(StoreUnavailable):c()
            self.assertEqual(len(t.calls),1)
    def test_no_secret_transport_without_explicit_request_or_verified_probe(self):
        factory=mock.Mock()
        with mock.patch.object(run,"wait_for_probe",return_value=None) as wait:
            r=run.run({**REQ,"aligned_game_id":None},SHA,"unused",api=mock.Mock(),transport_factory=factory,request_loader=lambda _:REQ,clock=lambda:NOW)
            self.assertEqual(r["status"],"HOLD_EXPLICIT_REQUEST");wait.assert_not_called();factory.assert_not_called()
            r=run.run(REQ,SHA,"unused",api=mock.Mock(),transport_factory=factory,request_loader=lambda _:REQ,clock=lambda:NOW)
            self.assertEqual(r["status"],"HOLD_SAME_COMMIT_REST_PROOF");factory.assert_not_called()
    def test_authorized_real_source_binding_aggregate_only(self):
        transport=Fake([CAT,CAT]);factory=mock.Mock(return_value=transport);api=mock.Mock();sources=[{}, {}, {}, {}]
        def pretend(*args,**kwargs):
            self.assertEqual(args,(*sources,REQ["aligned_game_id"]))
            self.assertEqual(kwargs["catalog_loader"](),CAT);self.assertEqual(kwargs["catalog_loader"](),CAT)
            self.assertIs(kwargs["transport_factory"](),transport)
            return run.report("PRIVATE_ALIGNED_PUBLICATION_VERIFIED",db_writes=1,catalog_checks=2),{"secret_receipt":"never print"}
        with mock.patch.object(run,"wait_for_probe",return_value=GIT),mock.patch.object(run,"head",return_value=SHA),\
             mock.patch.object(run,"read_sources",return_value=sources),mock.patch.object(run,"capture_and_publish",side_effect=pretend):
            summary=run.run(REQ,SHA,"trusted",api=api,transport_factory=factory,request_loader=lambda _:deepcopy(REQ),clock=lambda:NOW)
        self.assertEqual(summary["status"],"PRIVATE_ALIGNED_PUBLICATION_VERIFIED");self.assertEqual(summary["catalog_rest_reads"],2)
        self.assertNotIn("receipt",summary);self.assertNotIn("secret_receipt",str(summary));factory.assert_called_once()

