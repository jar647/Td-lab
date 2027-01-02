"""Fail-closed gate for V2 private board audit. GitHub run metadata only."""
import datetime as dt
import json
import os
import re
import subprocess

REPO="jar647/Td-lab"
BRANCH="prop-shop-v2"
WORKFLOW=".github/workflows/v2-nba-live-rest-probe.yml"
PROBES={"One bounded metadata-only REST probe","Explicit post-schema identifier-only REST probe","Bounded dashboard metadata and identifier REST probes"}
MAX_AGE=dt.timedelta(minutes=15)
MAX_RUNS=12

def result(status,run_id=None):
    out={"status":status,"authorized":status=="RECENT_REST_PROBE_VERIFIED",
         "db_requests":0,"provider_requests":0,"promotion":False}
    if type(run_id) is int: out["proof_run_id"]=run_id
    return out

def stamp(value):
    if not isinstance(value,str) or not value.endswith("Z"):
        raise ValueError("Missing UTC time")
    return dt.datetime.fromisoformat(value[:-1]+"+00:00")

def evaluate(runs, jobs_for, now):
    if not isinstance(runs,list) or len(runs)>MAX_RUNS or not runs:
        return result("REST_PROOF_MISSING")
    if now.tzinfo is None:
        return result("REST_PROOF_INVALID")
    # Use strict run-number order, never let an older success hide a newer
    # executed failure, pending attempt, or unrecognized evidence.
    if any(not isinstance(r,dict) or type(r.get("run_number")) is not int or
           type(r.get("id")) is not int for r in runs):
        return result("REST_PROOF_INVALID")
    if len({r["run_number"] for r in runs})!=len(runs):
        return result("REST_PROOF_INVALID")
    for r in sorted(runs,key=lambda r:r["run_number"],reverse=True):
        run_id=r["id"]
        if (r.get("path")!=WORKFLOW or r.get("event")!="push" or
            r.get("head_branch")!=BRANCH or
            (r.get("repository") or {}).get("full_name")!=REPO or
            (r.get("head_repository") or {}).get("full_name")!=REPO):
            return result("REST_PROOF_INVALID",run_id)
        if r.get("status")!="completed":
            return result("REST_PROOF_PENDING",run_id)
        jobs=jobs_for(run_id)
        if not isinstance(jobs,list) or len(jobs)>5 or any(not isinstance(j,dict) for j in jobs):
            return result("REST_PROOF_INVALID",run_id)
        live=[j for j in jobs if j.get("name")=="live"]
        if len(live)!=1:
            return result("REST_PROOF_INVALID",run_id)
        j=live[0]
        if j.get("status")!="completed":
            return result("REST_PROOF_PENDING",run_id)
        if j.get("conclusion")=="skipped":
            # Only a successful offline-only check can be skipped.
            if r.get("conclusion")=="success" and r.get("run_attempt")==1: continue
            return result("REST_PROOF_INVALID",run_id)
        steps=j.get("steps")
        if not isinstance(steps,list) or any(not isinstance(s,dict) for s in steps):
            return result("REST_PROOF_INVALID",run_id)
        executed=[s for s in steps if s.get("name") in PROBES and s.get("conclusion")!="skipped"]
        if len(executed)!=1:
            return result("REST_PROOF_INVALID",run_id)
        probe=executed[0]
        if (r.get("run_attempt")!=1 or r.get("conclusion")!="success" or
            j.get("conclusion")!="success" or probe.get("status")!="completed" or
            probe.get("conclusion")!="success"):
            return result("REST_PROOF_FAILED",run_id)
        try:
            completed=stamp(probe.get("completed_at"))
            if not dt.timedelta(0)<=now-completed<=MAX_AGE:
                return result("REST_PROOF_EXPIRED",run_id)
        except (ValueError,TypeError,OverflowError):
            return result("REST_PROOF_INVALID",run_id)
        sha=r.get("head_sha")
        if not isinstance(sha,str) or not re.fullmatch(r"[a-f0-9]{40}",sha):
            return result("REST_PROOF_INVALID",run_id)
        return {**result("RECENT_REST_PROBE_VERIFIED",run_id),
                "proof_completed_at":completed.isoformat(),"proof_head_sha":sha}
    return result("REST_PROOF_MISSING")

def main():
    report=result("REST_PROOF_INVALID")
    try:
        if os.environ.get("GITHUB_REPOSITORY")==REPO and os.environ.get("GITHUB_REF")=="refs/heads/"+BRANCH and os.environ.get("GITHUB_EVENT_NAME")=="workflow_dispatch" and os.environ.get("GITHUB_RUN_ATTEMPT")=="1":
            def api(path):
                return json.loads(subprocess.check_output(["gh","api",path],text=True,timeout=15,stderr=subprocess.DEVNULL))
            runs=api(f"repos/{REPO}/actions/workflows/v2-nba-live-rest-probe.yml/runs?branch={BRANCH}&per_page={MAX_RUNS}")["workflow_runs"]
            report=evaluate(runs,lambda i:api(f"repos/{REPO}/actions/runs/{i}/jobs?per_page=5")["jobs"],dt.datetime.now(dt.timezone.utc))
    except (OSError,ValueError,TypeError,KeyError,AttributeError,subprocess.SubprocessError):
        pass
    print("NBA_BOARD_RECOVERY_GATE",json.dumps(report,separators=(",",":")))
    if not report["authorized"]: raise SystemExit(1)

if __name__=="__main__":
    main()
