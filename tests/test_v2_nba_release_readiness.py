import unittest
from copy import deepcopy
from datetime import datetime,timedelta,timezone
from scripts.v2_nba_release_readiness import (ci_verified, release_commit_verified, rest_verified, quota_readiness, readiness, PrivateTableProbe, PATHS)
from scripts.propline_store import StoreUnavailable

NOW=datetime(2027,1,2,15,tzinfo=timezone.utc)
SHA="a"*40
RUN={"id":123,"head_sha":SHA,"head_branch":"prop-shop-v2","event":"push",
     "path":".github/workflows/v2-pricing-tests.yml","run_attempt":1,"conclusion":"success",
     "status":"completed","updated_at":(NOW-timedelta(hours=1)).isoformat(),
     "repository":{"full_name":"jar647/Td-lab"},"head_repository":{"full_name":"jar647/Td-lab"}}
JOBS=[{"name":j,"run_id":123,"head_sha":SHA,"status":"completed","conclusion":"success"}
      for j in ("test","expanded-capture-sql")]
REST={"status":"RECENT_REST_PROBE_VERIFIED","authorized":True,"proof_run_id":1,"proof_completed_at":(NOW-timedelta(minutes=1)).isoformat(),"proof_head_sha":SHA,"db_requests":0,"promotion":False}
EXP={"status":"EXPANDED_SCHEMA_VERIFIED","table_present":True,"validator_present":True,"permissions_verified":True,"promotion":False}
ALIGN={"status":"ALIGNED_SCHEMA_VERIFIED","table_present":True,"stamp_present":True,"permissions_verified":True,"promotion":False}
TABLES={"status":"PRIVATE_TABLE_REST_VERIFIED","expanded_rest_verified":True,"aligned_rest_verified":True,
        "db_reads":2,"db_writes":0,"provider_requests":0,"promotion":False,"verified_at":NOW.isoformat(),"proof_run_id":1}

def metadata():
    return {"observed_at":NOW.isoformat(),"manifests":[
        {"sport":sport,"fetched_at":(NOW-timedelta(seconds=20+i)).isoformat(),"quote_count":100,
         "quota":{"limit":5000,"used":500,"remaining":4500,"reset":int((NOW+timedelta(hours=8)).timestamp())}}
        for i,sport in enumerate(("basketball_nba","football_nfl"))],"refresh_states":[
        {"sport":sport,"status":"ok","attempted_at":(NOW-timedelta(seconds=10)).isoformat(),"next_due_at":(NOW+timedelta(minutes=5)).isoformat()}
        for sport in ("basketball_nba","football_nfl")]}

class FakeTransport:
    def __init__(self,results):self.results=iter(results);self.calls=[]
    def bounded_request(self,path,data=None,*,limit):
        self.calls.append((path,data,limit));r=next(self.results)
        if isinstance(r,Exception):raise r
        return r

class ReleaseReadinessTests(unittest.TestCase):
    def test_exact_commit_and_ci_jobs(self):
        self.assertTrue(ci_verified(RUN,JOBS,SHA,NOW))
        for change in ({"head_sha":"b"*40},{"run_attempt":2},{"head_branch":"main"},{"conclusion":"failure"},
                       {"updated_at":(NOW-timedelta(days=3)).isoformat()}):
            self.assertFalse(ci_verified({**RUN,**change},JOBS,SHA,NOW))
        self.assertFalse(ci_verified(RUN,JOBS[:1],SHA,NOW))
        self.assertFalse(ci_verified(RUN,[{**JOBS[0],"run_id":999},JOBS[1]],SHA,NOW))
    def test_quota_current_and_above_reserve(self):
        self.assertEqual(quota_readiness(metadata(),NOW)["status"],"QUOTA_AND_BOARD_VERIFIED")
        m=metadata();m["observed_at"]=(NOW-timedelta(minutes=2)).isoformat()
        self.assertEqual(quota_readiness(m,NOW)["status"],"QUOTA_METADATA_STALE")
        m=metadata();m["manifests"][0]["quota"]["reset"]=int((NOW-timedelta(seconds=1)).timestamp())
        self.assertEqual(quota_readiness(m,NOW)["status"],"QUOTA_EXPIRED_OR_STALE")
        m=metadata();m["manifests"][0]["quota"].update(used=3999,remaining=1001)
        self.assertEqual(quota_readiness(m,NOW)["status"],"QUOTA_RESERVE_HELD")
        m=metadata();m["refresh_states"][1]["status"]="rate_limited"
        self.assertEqual(quota_readiness(m,NOW)["status"],"SHARED_REFRESH_COOLDOWN")
        m=metadata();m["manifests"][0]["fetched_at"]=(NOW-timedelta(minutes=6)).isoformat()
        self.assertEqual(quota_readiness(m,NOW)["status"],"NBA_BOARD_STALE")
        m=metadata();m["manifests"][0]["quota"]={}
        self.assertEqual(quota_readiness(m,NOW)["status"],"QUOTA_METADATA_INVALID")
    def test_private_rest_identifier_only_and_no_retry(self):
        transport=FakeTransport([[],[{"receipt_digest":"a"*64}]])
        session=PrivateTableProbe(transport,lambda:(REST,EXP,ALIGN),clock=lambda:NOW)
        self.assertEqual(session.run(),TABLES)
        self.assertEqual(transport.calls,[(p,None,2048) for p,_ in PATHS])
        with self.assertRaises(StoreUnavailable):session.run()
        for first in (StoreUnavailable("Private store HTTP 402"),[{"payload":"raw"}]):
            t=FakeTransport([first])
            r=PrivateTableProbe(t,lambda:(REST,EXP,ALIGN),clock=lambda:NOW).run()
            self.assertEqual(r["status"],"PRIVATE_TABLE_PROBE_HELD");self.assertEqual(r["db_reads"],1)
            self.assertEqual(len(t.calls),1)
        t=FakeTransport([]);r=PrivateTableProbe(t,lambda:(REST,{**EXP,"permissions_verified":False},ALIGN)).run()
        self.assertEqual(r["status"],"PRIVATE_TABLE_PREFLIGHT_HELD");self.assertEqual(t.calls,[])
    def test_release_progression_never_promotes(self):
        args=dict(release_sha=SHA,ci_run=RUN,ci_jobs=JOBS,rest_proof=REST,
            expanded_schema=EXP,aligned_schema=ALIGN,table_probe=TABLES,metadata=metadata(),now=NOW)
        r=readiness(**args)
        self.assertEqual(r["status"],"READY_FOR_PRIVATE_SUPPLIED_SNAPSHOT_PILOT")
        self.assertFalse(r["production_ready"]);self.assertFalse(r["promotion"]);self.assertEqual(r["plays"],[])
        for k,v,status in (("ci_jobs",[],"HOLD_REGRESSION"),("rest_proof",{},"HOLD_REST_RECOVERY"),
           ("expanded_schema",{},"HOLD_EXPANDED_SCHEMA"),("aligned_schema",{},"HOLD_ALIGNED_SCHEMA"),
           ("table_probe",{},"HOLD_PRIVATE_TABLE_REST"),("table_probe",{**TABLES,"proof_run_id":2},"HOLD_PRIVATE_TABLE_REST"),
           ("table_probe",{**TABLES,"verified_at":(NOW-timedelta(minutes=16)).isoformat()},"HOLD_PRIVATE_TABLE_REST"),
           ("metadata",{},"HOLD_BOARD_OR_QUOTA")):
            self.assertEqual(readiness(**{**args,k:v})["status"],status)

    def test_rest_proof_freshness_and_head(self):
        self.assertTrue(rest_verified(REST,NOW,SHA))
        for value in (None,"garbage",(NOW-timedelta(minutes=16)).isoformat(),(NOW+timedelta(seconds=1)).isoformat()):
            proof={**REST,"proof_completed_at":value}
            self.assertFalse(rest_verified(proof,NOW,SHA))
            t=FakeTransport([])
            result=PrivateTableProbe(t,lambda:(proof,EXP,ALIGN),clock=lambda:NOW).run()
            self.assertEqual(result["status"],"PRIVATE_TABLE_PREFLIGHT_HELD")
            self.assertEqual(t.calls,[])
        self.assertFalse(rest_verified(REST,NOW,"b"*40))

    def test_request_only_chain_cannot_hide_code_changes(self):
        head="b"*40;next_head="c"*40
        def change(sha,parent):
            return {"sha":sha,"parents":[{"sha":parent}],"files":[{"filename":".github/v2-nba-rest-probe-request.json","status":"modified"}]}
        a=change(head,SHA);b=change(next_head,head)
        self.assertTrue(release_commit_verified(RUN,JOBS,SHA,next_head,[a,b],NOW))
        for chain in ([],[b],[b,a],[a,{**b,"parents":[{"sha":head},{"sha":SHA}]}],
                      [a,{**b,"files":b["files"]+[{"filename":"nba.html","status":"modified"}]}],
                      [a,{**b,"files":[{"filename":".github/v2-nba-rest-probe-request.json","status":"renamed"}]}],
                      [a,{**b,"files":None}],[a,{**b,"parents":[{"sha":"d"*40}]}]):
            self.assertFalse(release_commit_verified(RUN,JOBS,SHA,next_head,chain,NOW))
        args=dict(release_sha=SHA,ci_run=RUN,ci_jobs=JOBS,rest_proof={**REST,"proof_head_sha":next_head},
                  expanded_schema=EXP,aligned_schema=ALIGN,table_probe=TABLES,metadata=metadata(),now=NOW,
                  head_sha=next_head,request_commits=[a,b])
        self.assertEqual(readiness(**args)["status"],"READY_FOR_PRIVATE_SUPPLIED_SNAPSHOT_PILOT")
        self.assertEqual(readiness(**{**args,"rest_proof":REST})["status"],"HOLD_REST_RECOVERY")
        self.assertEqual(readiness(**{**args,"rest_proof":{**REST,"proof_head_sha":next_head,
                    "proof_completed_at":(NOW-timedelta(minutes=16)).isoformat()}})["status"],"HOLD_REST_RECOVERY")

    def test_expired_mid_probe_stops_second_read(self):
        clock=iter([NOW,NOW,NOW+timedelta(minutes=15)])
        transport=FakeTransport([[]])
        r=PrivateTableProbe(transport,lambda:(REST,EXP,ALIGN),clock=lambda:next(clock)).run()
        self.assertEqual(r["status"],"PRIVATE_TABLE_PROBE_HELD")
        self.assertEqual(r["db_reads"],1)
        self.assertEqual(len(transport.calls),1)
