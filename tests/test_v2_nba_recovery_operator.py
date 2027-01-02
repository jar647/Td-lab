"""All tests use synthetic GitHub and private transport; no network."""
import unittest
from copy import deepcopy
from datetime import timedelta
from scripts.v2_nba_recovery_operator import run_operator,collect_github,ROOT,CI,REST
from scripts.v2_nba_rest_probe_request import REQUEST
from scripts.v2_nba_board_recovery_gate import WORKFLOW,MAX_RUNS
from scripts.propline_store import StoreUnavailable
from test_v2_nba_release_readiness import NOW,SHA,RUN,JOBS,EXP,ALIGN,metadata

TIP="b"*40
REST_ID=912
class Github:
    def __init__(self):
        self.tip=TIP;self.requests=[];self.branch_reads=0
        self.ci_run=deepcopy(RUN);self.ci_jobs=deepcopy(JOBS)
        self.commit={"sha":TIP,"parents":[{"sha":SHA}],
                     "files":[{"filename":REQUEST,"status":"modified"}]}
        self.probe={"id":REST_ID,"run_number":1,"path":WORKFLOW,"event":"push",
            "head_branch":"prop-shop-v2","head_sha":TIP,
            "repository":{"full_name":"jar647/Td-lab"},"head_repository":{"full_name":"jar647/Td-lab"},
            "status":"completed","conclusion":"success","run_attempt":1}
        self.probe_jobs=[{"name":"live","status":"completed","conclusion":"success",
                           "steps":[{"name":"One bounded metadata-only REST probe","status":"completed",
                             "conclusion":"success","completed_at":(NOW-timedelta(minutes=1)).isoformat().replace("+00:00","Z")}]}]
        self.change_head_on=None
    @staticmethod
    def page(key,rows):return {"total_count":len(rows),key:deepcopy(rows)}
    def __call__(self,path):
        self.requests.append(path)
        if path==ROOT+"/git/ref/heads/prop-shop-v2":
            self.branch_reads+=1
            return {"ref":"refs/heads/prop-shop-v2","object":{"type":"commit","sha":
                "c"*40 if self.branch_reads==self.change_head_on else self.tip}}
        if "/actions/workflows/"+CI+"/runs?" in path:
            return self.page("workflow_runs",[self.ci_run] if "head_sha="+SHA in path else [])
        if path==ROOT+"/commits/"+TIP+"?per_page=2&page=1":return deepcopy(self.commit)
        if "/actions/runs/"+str(RUN["id"])+"/jobs?" in path:return self.page("jobs",self.ci_jobs)
        if "/actions/workflows/"+REST+"/runs?" in path:return self.page("workflow_runs",[self.probe])
        if "/actions/runs/"+str(REST_ID)+"/jobs?" in path:return self.page("jobs",self.probe_jobs)
        raise AssertionError(path)

class Transport:
    def __init__(self):self.calls=[];self.fail=False
    def bounded_request(self,path,*,limit):
        self.calls.append((path,limit))
        if self.fail:raise StoreUnavailable("HTTP 402")
        return []

class OperatorTests(unittest.TestCase):
    def setUp(self):
        self.github=Github();self.transport=Transport();self.factory_calls=0;self.catalog_calls=0
        self.catalog={"expanded_schema":EXP,"aligned_schema":ALIGN,"metadata":metadata()}
    def factory(self):
        self.factory_calls+=1;return self.transport
    def loader(self):
        self.catalog_calls+=1;return self.catalog
    def run_gate(self,probe=False,clock=lambda:NOW):
        return run_operator(self.github,self.loader,self.factory,probe_tables=probe,clock=clock)

    def test_default_is_diagnostics_only(self):
        result=self.run_gate()
        self.assertEqual(result["status"],"READY_FOR_EXPLICIT_TABLE_PROBE")
        self.assertEqual(self.factory_calls,0)
        self.assertEqual(self.transport.calls,[])
        self.assertEqual(result["db_reads"],0)
        self.assertEqual(result["provider_requests"],0)
        self.assertFalse(result["promotion"])
        self.assertFalse(result["production_ready"])

    def test_explicit_two_identifiers_and_success(self):
        result=self.run_gate(True)
        self.assertEqual(result["status"],"READY_FOR_PRIVATE_SUPPLIED_SNAPSHOT_PILOT")
        self.assertEqual(result["db_reads"],2)
        self.assertEqual(self.factory_calls,1)
        self.assertEqual(len(self.transport.calls),2)
        self.assertTrue(all(limit==2048 for _,limit in self.transport.calls))
        self.assertTrue(all("payload" not in path and "limit=1" in path for path,_ in self.transport.calls))
        self.assertTrue(all(result["checks"].values()))

    def test_no_tested_continuity_no_catalog_or_rest(self):
        self.github.commit["files"].append({"filename":"nba.html","status":"modified"})
        result=self.run_gate(True)
        self.assertEqual(result["status"],"HOLD_GITHUB_EVIDENCE")
        self.assertEqual((self.catalog_calls,self.factory_calls),(0,0))

    def test_failed_ci_is_not_replaced_by_prior_success(self):
        self.github.ci_run["conclusion"]="failure"
        self.assertEqual(self.run_gate(True)["status"],"HOLD_GITHUB_EVIDENCE")
        self.assertEqual(self.catalog_calls,0)

    def test_proof_for_other_head_or_expired_holds(self):
        self.github.probe["head_sha"]="d"*40
        self.assertEqual(self.run_gate(True)["status"],"HOLD_REST_RECOVERY")
        self.github.probe["head_sha"]=TIP
        self.github.probe_jobs[0]["steps"][0]["completed_at"]=(NOW-timedelta(minutes=16)).isoformat().replace("+00:00","Z")
        self.assertEqual(self.run_gate(True)["status"],"HOLD_REST_RECOVERY")
        self.assertEqual((self.catalog_calls,self.factory_calls),(0,0))

    def test_schema_and_quota_preflight_before_transport(self):
        self.catalog["expanded_schema"]={}
        self.assertEqual(self.run_gate(True)["status"],"HOLD_EXPANDED_SCHEMA")
        self.catalog["expanded_schema"]=EXP;self.catalog["aligned_schema"]={}
        self.assertEqual(self.run_gate(True)["status"],"HOLD_ALIGNED_SCHEMA")
        self.catalog["aligned_schema"]=ALIGN;self.catalog["metadata"]={}
        self.assertEqual(self.run_gate(True)["status"],"HOLD_BOARD_OR_QUOTA")
        self.assertEqual(self.factory_calls,0)

    def test_402_one_read_no_retry(self):
        self.transport.fail=True
        result=self.run_gate(True)
        self.assertEqual(result["status"],"HOLD_PRIVATE_TABLE_REST")
        self.assertEqual(result["db_reads"],1)
        self.assertEqual(len(self.transport.calls),1)

    def test_branch_movement_before_or_after_rest_blocks(self):
        self.github.change_head_on=2
        self.assertEqual(self.run_gate(True)["status"],"HOLD_CHANGED_OR_EXPIRED_EVIDENCE")
        self.assertEqual(self.factory_calls,0)
        self.github.branch_reads=0;self.github.change_head_on=3
        result=self.run_gate(True)
        self.assertEqual(result["status"],"HOLD_CHANGED_OR_EXPIRED_EVIDENCE")
        self.assertEqual(result["db_reads"],2)

    def test_incomplete_job_list_does_not_pass(self):
        old=self.github
        def partial(path):
            r=old(path)
            if "/actions/runs/"+str(RUN["id"])+"/jobs?" in path:r["total_count"]=3
            return r
        result=run_operator(partial,self.loader,self.factory,probe_tables=True,clock=lambda:NOW)
        self.assertEqual(result["status"],"HOLD_GITHUB_EVIDENCE")
        self.assertEqual(self.factory_calls,0)
    
    def test_recheck_quota_freshness_after_private_reads(self):
        # Time moves forward during the second bounded read. Proof is still
        # recent but the 60-second shared quota observation has expired.
        current=[NOW]
        def clock():return current[0]
        original=self.transport.bounded_request
        def bounded(path,*,limit):
            r=original(path,limit=limit)
            if len(self.transport.calls)==2:current[0]=NOW+timedelta(seconds=61)
            return r
        self.transport.bounded_request=bounded
        result=self.run_gate(True,clock)
        self.assertEqual(result["status"],"HOLD_BOARD_OR_QUOTA")
        self.assertEqual(result["db_reads"],2)

    def dashboard_gate(self,probe=False):
        return run_operator(self.github,self.loader,self.factory,probe_tables=probe,
                            dashboard=True,clock=lambda:NOW)

    def test_dashboard_needs_its_own_schema_and_permissions_before_any_rest(self):
        self.assertEqual(self.dashboard_gate(True)["status"],"HOLD_CATALOG_EVIDENCE")
        from test_v2_nba_private_feed_publish import SCHEMA
        for row in ({},{**SCHEMA,"permissions_verified":False},{**SCHEMA,"publisher_present":False},
                    {**SCHEMA,"promotion":True},{**SCHEMA,"feed":{"secret":"synthetic"}}):
            self.catalog["private_research_schema"]=row
            self.assertEqual(self.dashboard_gate(True)["status"],"HOLD_PRIVATE_RESEARCH_SCHEMA")
        self.assertEqual(self.factory_calls,0)
        self.assertEqual(self.transport.calls,[])

    def test_dashboard_ready_still_read_only_no_extra_probe(self):
        from test_v2_nba_private_feed_publish import SCHEMA
        self.catalog["private_research_schema"]=deepcopy(SCHEMA)
        out=self.dashboard_gate()
        self.assertEqual(out["status"],"READY_FOR_EXPLICIT_TABLE_PROBE")
        self.assertTrue(out["private_research_schema"])
        self.assertEqual(self.factory_calls,0)
        out=self.dashboard_gate(True)
        self.assertEqual(out["status"],"READY_FOR_PRIVATE_DASHBOARD_PILOT")
        self.assertTrue(all(out["checks"].values()))
        self.assertEqual((out["db_reads"],out["db_writes"],out["provider_requests"]),(2,0,0))
        self.assertEqual(len(self.transport.calls),2)
        self.assertFalse(out["production_ready"])
        self.assertFalse(out["promotion"])

    def test_dashboard_mode_does_not_skip_failed_rest_or_stale_core_metadata(self):
        from test_v2_nba_private_feed_publish import SCHEMA
        self.catalog["private_research_schema"]=deepcopy(SCHEMA)
        self.github.probe["head_sha"]="d"*40
        self.assertEqual(self.dashboard_gate(True)["status"],"HOLD_REST_RECOVERY")
        self.assertEqual(self.catalog_calls,0)
        self.github.probe["head_sha"]=TIP
        self.catalog["metadata"]={}
        self.assertEqual(self.dashboard_gate(True)["status"],"HOLD_BOARD_OR_QUOTA")
        self.assertEqual(self.factory_calls,0)
