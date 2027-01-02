import datetime as dt
import unittest
from scripts.v2_nba_board_recovery_gate import evaluate, REPO, BRANCH, WORKFLOW

NOW=dt.datetime(2027,1,1,14,30,tzinfo=dt.timezone.utc)
def run(n=1,**kw):
    return dict(id=n,run_number=n,path=WORKFLOW,event="push",head_branch=BRANCH,
        repository={"full_name":REPO},head_repository={"full_name":REPO},head_sha="a"*40,
        status="completed",conclusion="success",run_attempt=1,**{})|kw
def jobs(**kw):
    return [dict(name="live",status="completed",conclusion="success",steps=[
        dict(name="One bounded metadata-only REST probe",status="completed",conclusion="success",completed_at="2027-01-01T14:25:00Z"),
        dict(name="Explicit post-schema identifier-only REST probe",status="completed",conclusion="skipped")])|kw]
def check(runs, by_id, now=NOW):
    return evaluate(runs, lambda i:by_id[i],now)
class GateTest(unittest.TestCase):
    def test_recent_verified(self):
        p=check([run()],{1:jobs()})
        self.assertTrue(p["authorized"])
        self.assertEqual(p["proof_head_sha"],"a"*40)
        self.assertEqual(p["proof_completed_at"],"2027-01-01T14:25:00+00:00")
        self.assertFalse(check([run(head_sha=None)],{1:jobs()})["authorized"])
    def test_latest_failure_beats_old_success(self):
        p=check([run(),run(2,conclusion="failure")],{1:jobs(),2:jobs(conclusion="failure")})
        self.assertFalse(p["authorized"]);self.assertEqual(p["proof_run_id"],2)
    def test_skip_offline_run_only(self):
        self.assertTrue(check([run(),run(2)],{1:jobs(),2:jobs(conclusion="skipped")})["authorized"])
        self.assertFalse(check([run(),run(2,conclusion="failure")],{1:jobs(),2:jobs(conclusion="skipped")})["authorized"])
    def test_stale_future_and_rerun(self):
        self.assertFalse(check([run()],{1:jobs()},NOW+dt.timedelta(minutes=20))["authorized"])
        self.assertFalse(check([run()],{1:jobs()},NOW-dt.timedelta(minutes=10))["authorized"])
        self.assertFalse(check([run(run_attempt=2)],{1:jobs()})["authorized"])
    def test_missing_or_wrong_source(self):
        self.assertFalse(check([],{})["authorized"])
        for r in [run(head_branch="main"),run(head_repository={"full_name":"other/repo"}),run(path="other.yml"),run(event="workflow_dispatch")]:
            self.assertFalse(check([r],{1:jobs()})["authorized"])
    def test_pending_and_bad_step(self):
        self.assertFalse(check([run(2,status="in_progress"),run()],{1:jobs()})["authorized"])
        self.assertFalse(check([run()],{1:jobs(steps=[])})["authorized"])
        self.assertFalse(check([run()],{1:jobs(steps=[{"name":"One bounded metadata-only REST probe","conclusion":"failure","status":"completed"}])})["authorized"])
    def test_no_secret_or_quote_output(self):
        p=check([run(2,conclusion="failure")],{2:jobs(conclusion="failure")})
        self.assertEqual(p["db_requests"],0);self.assertEqual(p["provider_requests"],0);self.assertFalse(p["promotion"])
        self.assertEqual(set(p),{"status","authorized","db_requests","provider_requests","promotion","proof_run_id"})

    def test_dashboard_combined_probe_is_valid_fresh_proof_only_on_success(self):
        step={"name":"Bounded dashboard metadata and identifier REST probes","status":"completed",
              "conclusion":"success","completed_at":"2027-01-01T14:25:00Z"}
        skipped=[{"name":n,"status":"completed","conclusion":"skipped"} for n in
                 ("One bounded metadata-only REST probe","Explicit post-schema identifier-only REST probe")]
        self.assertTrue(check([run()],{1:jobs(steps=skipped+[step])})["authorized"])
        self.assertFalse(check([run()],{1:jobs(steps=skipped+[{**step,"conclusion":"failure"}])})["authorized"])
        self.assertFalse(check([run(run_attempt=2)],{1:jobs(steps=skipped+[step])})["authorized"])
