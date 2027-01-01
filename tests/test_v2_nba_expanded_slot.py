import unittest
from unittest.mock import patch
from copy import deepcopy
from datetime import timedelta
from scripts.v2_nba_expanded_slot import ExpandedSlot,QUERY,PATH
from scripts.v2_nba_expanded_capture import ExpandedCaptureSession,bind_archive
from scripts.nba_crossbook_forward import capture_due_slot
from scripts.propline_provider import ProviderUnavailable
from scripts.propline_store import StoreUnavailable
from test_v2_nba_release_readiness import NOW,SHA,RUN,JOBS,REST,EXP,ALIGN,TABLES,metadata

def evidence():
    return {"readiness_inputs":dict(release_sha=SHA,ci_run=RUN,ci_jobs=JOBS,rest_proof=REST,
        expanded_schema=EXP,aligned_schema=ALIGN,table_probe=TABLES,metadata=metadata()),
        "provider_entitlement":{"source":"provider_support","verified_at":NOW.isoformat(),
            "expires_at":(NOW+timedelta(hours=1)).isoformat(),"path":PATH,"query":deepcopy(QUERY),
            "entitled":True,"core_units":1,"expanded_units":1}}

class API:
    def __init__(self,board,delta=1,fail=False):
        self.calls=0;self.retries=0;self.call_cap=2;self.renew=lambda:None
        self.board=board;self.delta=delta;self.fail=fail;self.request=None
        self.quota={}
    def get(self,path,**query):
        self.calls+=1;self.request=(path,query)
        if self.fail:raise ProviderUnavailable("test failure")
        self.quota={**metadata()["manifests"][0]["quota"],"used":500+self.delta,"remaining":4500-self.delta}
        return self.board

class Store:
    def __init__(self,bad=False):
        self.rows=[];self.expanded=None;self.writes=0;self.bad=bad
    def _request(self,path,data=None):
        if data is not None:
            self.rows=data;self.writes+=1
        return [{"capture_id":r["capture_id"]} for r in self.rows]
    def bounded_request(self,path,data,*,limit):
        self.expanded=data[0];self.writes+=1
        return [] if self.bad else [{**{k:v for k,v in self.expanded.items() if k!="payload"},"stored_at":NOW.isoformat()}]

class ExpandedSlotTests(unittest.TestCase):
    def setUp(self):
        self.ev=evidence()
        seen=(NOW-timedelta(seconds=10)).isoformat()
        self.tip=(NOW+timedelta(hours=2)).isoformat()
        def market(m):
            return {"key":m,"last_update":seen,"line_type":"main","outcomes":[
                {"name":s,"point":5.5,"price":-110,"player_id":"nba:100",
                 "last_seen_at":seen} for s in ("Over","Under")]}
        self.board=[{"sport_key":"basketball_nba","id":"100","commence_time":self.tip,
                     "bookmakers":[{"key":book,"markets":[market(m) for m in QUERY["markets"].split(",")]}
                                   for book in ("hardrock","draftkings","fanduel","betmgm")]}]
        self.store=Store()
        self.api=API(self.board)
        self.work={"bytes":0,"capture_count_today":0}
    def slot(self):
        session=ExpandedCaptureSession(self.store,lambda:{**REST,"expanded_schema_verified":True},clock=lambda:NOW)
        return ExpandedSlot(session,lambda:self.ev)
    def run_slot(self,slot=None,**kwargs):
        return capture_due_slot(self.store,self.api,lambda:NOW,self.work,[self.tip],
                                expanded_slot=slot or self.slot(),**kwargs)
    def test_one_call_same_receipt_and_private_handoff(self):
        s=self.slot();r=self.run_slot(s)
        self.assertEqual(r["status"],"PRIVATE_CAPTURE_VERIFIED")
        self.assertEqual(self.api.request,(PATH,QUERY));self.assertEqual(self.api.calls,1)
        self.assertEqual(self.api.request[1]["line_type"],"main")
        self.assertEqual(len(self.store.rows),12);self.assertEqual(r["expanded"]["stored_pairs"],32)
        self.assertEqual(self.store.writes,2)
        board,receipt=s.verified_snapshot()
        self.assertTrue(all(x["capture_id"]==receipt["capture_id"] for x in self.store.rows))
        self.assertEqual(len(bind_archive(board,NOW,receipt["capture_id"],receipt,NOW)),32)
        self.assertNotIn("nba:100",str(r));self.assertNotIn("-110",str(r))
        self.assertEqual(self.run_slot(s)["status"],"EXPANDED_SLOT_HELD")
        self.assertEqual(self.api.calls,1)
    def test_due_only_no_force(self):
        self.work["capture_count_today"]=24
        self.assertEqual(self.run_slot(),"NOT_DUE")
        self.work["capture_count_today"]=0
        self.assertEqual(self.run_slot(force=True)["status"],"EXPANDED_FORCE_HELD")
        self.assertEqual(self.api.calls,0)
    def test_missing_or_costly_entitlement_does_not_fetch(self):
        for change in ({"entitled":False},{"expanded_units":2},{"query":{}},
                       {"expires_at":NOW.isoformat()},{"source":"assumption"}):
            self.ev=evidence();self.ev["provider_entitlement"].update(change)
            self.assertEqual(self.run_slot()["status"],"EXPANDED_SLOT_HELD")
        self.ev=evidence();self.ev["readiness_inputs"]["metadata"]={}
        self.assertEqual(self.run_slot()["status"],"EXPANDED_SLOT_HELD")
        self.assertEqual(self.api.calls,0)
    def test_prior_spend_or_retries_held(self):
        self.api.retries=1
        self.assertEqual(self.run_slot()["status"],"EXPANDED_SLOT_HELD")
        self.api.retries=0;self.api.calls=1
        self.assertEqual(self.run_slot()["status"],"EXPANDED_SLOT_HELD")
        self.assertIsNone(self.api.request)
    def test_quota_mismatch_preserves_core(self):
        self.api.delta=2;s=self.slot();r=self.run_slot(s)
        self.assertEqual(r["status"],"CORE_VERIFIED_EXPANDED_QUOTA_HELD")
        self.assertTrue(r["stop_provider"]);self.assertEqual(self.api.calls,1)
        self.assertEqual(self.store.writes,1)
        with self.assertRaises(StoreUnavailable):s.verified_snapshot()
    def test_failed_write_preserves_core(self):
        self.store.bad=True;s=self.slot();r=self.run_slot(s)
        self.assertEqual(r["status"],"CORE_VERIFIED_EXPANDED_STORAGE_HELD")
        self.assertEqual(self.api.calls,1);self.assertEqual(self.store.writes,2)
        with self.assertRaises(StoreUnavailable):s.verified_snapshot()
    def test_provider_error_never_retries(self):
        self.api.fail=True;r=self.run_slot()
        self.assertEqual(r["status"],"EXPANDED_PROVIDER_UNAVAILABLE")
        self.assertEqual(self.api.calls,1);self.assertEqual(self.store.writes,0)
    def test_default_capture_stays_core(self):
        r=capture_due_slot(self.store,self.api,lambda:NOW,self.work,[self.tip])
        self.assertEqual(r["status"],"PRIVATE_CAPTURE_VERIFIED")
        self.assertEqual(set(self.api.request[1]["markets"].split(",")),
                         {"player_points","player_rebounds","player_assists"})
        self.assertEqual(self.api.calls,1);self.assertEqual(self.store.writes,1)

    def test_verified_slot_research_no_second_write_or_pull(self):
        from scripts.v2_nba_expanded_pilot import run_verified_slot_pilot
        s=self.slot()
        with self.assertRaises(StoreUnavailable):
            run_verified_slot_pilot(s,verified_settlement=[],evidence=[],clock=lambda:NOW)
        self.assertEqual(self.run_slot(s)["status"],"PRIVATE_CAPTURE_VERIFIED")
        original,receipt=s.verified_snapshot()
        with patch("scripts.v2_nba_expanded_pilot.run_prop_parlays",return_value={"status":"RESEARCH_ONLY","plays":[]}) as research:
            result=run_verified_slot_pilot(s,verified_settlement=[],evidence=[],clock=lambda:NOW)
            args,kwargs=research.call_args
            self.assertEqual(args,(original,NOW,receipt["capture_id"]))
            self.assertEqual(kwargs["expanded_archive"],receipt)
            self.assertEqual(result["provider_requests"],0)
            self.assertEqual(result["db_requests"],0)
            self.assertEqual(result["plays"],[])
            self.assertFalse(result["promotion"])
        self.assertEqual(self.api.calls,1);self.assertEqual(self.store.writes,2)
        with self.assertRaises(ValueError):
            run_verified_slot_pilot(s,verified_settlement=[],evidence=[],clock=lambda:NOW+timedelta(minutes=6))
