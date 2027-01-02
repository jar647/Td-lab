"""Offline runner checks. No hosted access or provider calls."""
from copy import deepcopy
from datetime import timedelta
from unittest import TestCase,mock
from scripts import v2_nba_live_expanded_capture as run
from scripts.v2_nba_rest_probe_request import authorize,REQUEST,BRANCH
from test_v2_nba_private_receipts import NOW,proof,Fake
from test_v2_nba_rest_probe_request import VALID

SHA="a"*40
ENT={"source":"provider_documentation","path":run.PATH,"query":run.QUERY,
     "verified_at":(NOW-timedelta(minutes=1)).isoformat(),"expires_at":(NOW+timedelta(hours=1)).isoformat(),
     "entitled":True,"core_units":1,"expanded_units":1}
REQ={**VALID,"mode":"dashboard_tables","expanded_entitlement":ENT}
CAT={"expanded_schema":{"status":"EXPANDED_SCHEMA_VERIFIED","table_present":True,"validator_present":True,"permissions_verified":True,"promotion":False},
     "aligned_schema":{"status":"ALIGNED_SCHEMA_VERIFIED","table_present":True,"stamp_present":True,"permissions_verified":True,"promotion":False},
     "observed_at":NOW.isoformat()}
GIT={"head_sha":SHA,"rest_proof":proof()}

class LiveExpanded(TestCase):
    def test_exact_entitlement(self):
        self.assertTrue(run.entitlement_valid(ENT,lambda:NOW))
        for delta in ({"expanded_units":2},{"query":{}},{"path":"/other"},{"entitled":False},{"expires_at":NOW.isoformat()}):
            self.assertFalse(run.entitlement_valid({**ENT,**delta},lambda:NOW))
    def test_mutually_exclusive_request(self):
        from scripts.v2_nba_rest_probe_request import parse_time
        t=parse_time(REQ["issued_at"])
        args=dict(changed={REQUEST},ref=BRANCH,attempt="1",now=t)
        self.assertTrue(authorize(REQ,**args))
        self.assertFalse(authorize({**REQ,"aligned_game_id":"401910241"},**args))
        self.assertFalse(authorize({**REQ,"mode":"metadata"},**args))
        self.assertFalse(authorize(REQ,**{**args,"attempt":"2"}))
    def test_no_transport_when_request_or_proof_held(self):
        factory=mock.Mock();forward=mock.Mock()
        with mock.patch.object(run,"wait_for_probe",return_value=None) as wait:
            for req in (None, {**REQ,"expanded_entitlement":{**ENT,"query":{}}},REQ):
                r=run.run(req,SHA,api=mock.Mock(),transport_factory=factory,request_loader=lambda _:req,
                    clock=lambda:NOW,forward_runner=forward)
                self.assertEqual(r["provider_requests"],0)
            wait.assert_called_once();factory.assert_not_called();forward.assert_not_called()
    def test_catalog_and_identifier_probe_before_forward(self):
        for responses,expected in (([CAT,[],[]],"HOLD_EXPANDED_CAPTURE"),([CAT,{"bad":True}],"HOLD_PRIVATE_TABLES"),
                  ([{**CAT,"unexpected":"raw"}],"HOLD_CATALOG")):
            t=Fake(responses);forward=mock.Mock(return_value={"capture":"NOT_DUE","provider_requests":0})
            with mock.patch.object(run,"wait_for_probe",return_value=GIT),mock.patch.object(run,"head",return_value=SHA),mock.patch.object(run,"rest_verified",return_value=True):
                with mock.patch("scripts.v2_nba_release_readiness.rest_verified",return_value=True):
                    r=run.run(REQ,SHA,api=mock.Mock(),transport_factory=lambda:t,request_loader=lambda _:REQ,
                        clock=lambda:NOW,forward_runner=forward)
            self.assertEqual(r["status"],expected)
            self.assertEqual(r["provider_requests"],0)
            self.assertEqual(forward.call_count,int(expected=="HOLD_EXPANDED_CAPTURE"))
            self.assertEqual(len(t.calls),len(responses))
    def test_verified_capture_handoff_reports_aggregate_only(self):
        t=Fake([CAT,[],[]])
        def forward(*,expanded_slot,clock):
            expanded_slot.verified_snapshot=mock.Mock(return_value=([{"raw":"never print"}],{"raw":"private"}))
            return {"provider_requests":1,"capture":{"status":"PRIVATE_CAPTURE_VERIFIED",
                "expanded":{"stored_pairs":42}}}
        with mock.patch.object(run,"wait_for_probe",return_value=GIT),mock.patch.object(run,"head",return_value=SHA),mock.patch.object(run,"rest_verified",return_value=True),mock.patch("scripts.v2_nba_release_readiness.rest_verified",return_value=True),mock.patch.object(run,"coverage",return_value={"markets":{}}) as counts:
            r=run.run(REQ,SHA,api=mock.Mock(),transport_factory=lambda:t,request_loader=lambda _:REQ,
                clock=lambda:NOW,forward_runner=forward)
        counts.assert_called_once()
        self.assertEqual(r,{"status":"PRIVATE_EXPANDED_COVERAGE_VERIFIED","promotion":False,"plays":[],
            "provider_requests":1,"coverage":{"markets":{}},"stored_pairs":42})
        self.assertNotIn("raw",str(r))

class LiveResearch(TestCase):
    def setUp(self):
        self.req={**REQ,"private_research":{"evidence_game_id":None}}
        self.owner="10000000-0000-4000-8000-000000000001"
        self.catalog={**CAT,"owner_id":self.owner,"research_schema":{
            "status":"PRIVATE_RESEARCH_SCHEMA_VERIFIED","table_present":True,
            "publisher_present":True,"permissions_verified":True,"promotion":False}}
        from scripts.v2_settlement_scope import SettlementScope,PairRule
        self.scope=SettlementScope("test",tuple(PairRule(book,"h2h","synthetic","offline fixture",
            "r","r",NOW-timedelta(minutes=1),NOW+timedelta(hours=1))
            for book in ("hardrock","draftkings","fanduel","pinnacle")),(("h2h","r"),))

    def execute(self,t,forward,*,scope=None,req=None):
        req=self.req if req is None else req
        factory=mock.Mock(return_value=t)
        writer=mock.Mock()
        with mock.patch.object(run,"wait_for_probe",return_value=GIT),mock.patch.object(run,"head",return_value=SHA),mock.patch.object(run,"rest_verified",return_value=True),mock.patch("scripts.v2_nba_release_readiness.rest_verified",return_value=True),mock.patch.object(run,"coverage",return_value={"markets":{}}):
            result=run.run(req,SHA,api=mock.Mock(),transport_factory=factory,request_loader=lambda _:req,
                clock=lambda:NOW,forward_runner=forward,scope_loader=lambda _:scope,
                research_transport_factory=lambda:writer)
        return result,factory

    def test_explicit_request_shape(self):
        from scripts.v2_nba_rest_probe_request import parse_time
        args=dict(changed={REQUEST},ref=BRANCH,attempt="1",now=parse_time(REQ["issued_at"]))
        self.assertTrue(authorize(self.req,**args))
        self.assertFalse(authorize({**self.req,"private_research":{"evidence_game_id":"bad"}},**args))
        self.assertFalse(authorize({**self.req,"private_research":{"evidence_game_id":None,"owner":self.owner}},**args))
        self.assertFalse(authorize({**VALID,"private_research":{"evidence_game_id":None}},**args))

    def test_unreviewed_scope_consumes_no_provider_or_database(self):
        t=Fake([]);forward=mock.Mock()
        result,factory=self.execute(t,forward)
        self.assertEqual(result["status"],"HOLD_SETTLEMENT_SCOPE")
        self.assertEqual(result["provider_requests"],0)
        factory.assert_not_called();forward.assert_not_called()

    def test_missing_owner_holds_before_provider(self):
        t=Fake([{**self.catalog,"owner_id":None}]);forward=mock.Mock()
        result,_=self.execute(t,forward,scope=self.scope)
        self.assertEqual(result["status"],"HOLD_RESEARCH_OWNER_OR_SCHEMA")
        forward.assert_not_called()

    def test_research_handoff_preserves_owner_and_returns_counts_only(self):
        t=Fake([self.catalog,[],[]])
        def forward(*,private_research,clock):
            self.assertEqual(private_research.publisher.owner,self.owner)
            self.assertEqual(private_research.release_sha,SHA)
            self.assertEqual(private_research.options["verified_settlement"],self.scope)
            private_research.slot.verified_snapshot=mock.Mock(return_value=([],{}))
            return {"provider_requests":1,"capture":{"status":"PRIVATE_CAPTURE_VERIFIED"},
                "private_publication":{"status":"PRIVATE_FEED_PUBLISHED","candidates":2,"tickets":1}}
        result,_=self.execute(t,forward,scope=self.scope)
        self.assertEqual(result["status"],"PRIVATE_RESEARCH_PUBLICATION_VERIFIED")
        self.assertEqual((result["candidates"],result["tickets"]),(2,1))
        self.assertNotIn(self.owner,str(result))
        self.assertEqual(result["plays"],[])
        self.assertFalse(result["promotion"])

    def test_optional_evidence_requires_unique_exact_digest(self):
        t=Fake([[],[{"receipt_digest":"a"*64},{"receipt_digest":"b"*64}]])
        for _ in range(2):
            self.assertEqual(run.recover_evidence("401910241",t,lambda:True,proof(),lambda:NOW),[])
        self.assertEqual(len(t.calls),2)
        t=Fake([[{"receipt_digest":"a"*64}]])
        with mock.patch.object(run,"ReceiptSession") as session:
            session.return_value.recover.return_value={"receipt":"private","publication":"verified"}
            result=run.recover_evidence("401910241",t,lambda:True,proof(),lambda:NOW)
            session.return_value.recover.assert_called_once_with("401910241","a"*64)
            self.assertEqual(len(result),1)
