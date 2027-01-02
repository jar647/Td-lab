"""Explicit read-only V2 recovery operator; no migrations, odds or promotion.

The catalog bundle comes ONLY from authenticated private management SQL
(the documented read-only preflights and current aggregate metadata). The
GitHub proof is collected independently from the actual branch and workflows.
No raw quotes, credentials, or supplied catalog data are printed.
"""
import argparse
from datetime import datetime,timezone
import json
import os
import re
import subprocess

from scripts.v2_nba_board_recovery_gate import evaluate,MAX_RUNS
from scripts.v2_nba_release_readiness import (
    REPO,BRANCH,release_commit_verified,rest_verified,schema_verified,
    quota_readiness,readiness,PrivateTableProbe,
)
from scripts.v2_nba_rest_probe_request import REQUEST
from scripts.v2_nba_private_receipts import ReceiptTransport
from scripts.v2_nba_private_feed_publish import schema_verified as private_research_schema_verified

ROOT="repos/"+REPO
SHA=re.compile(r"[a-f0-9]{40}")
CI="v2-pricing-tests.yml"
REST="v2-nba-live-rest-probe.yml"
MAX_REQUEST_COMMITS=4
MAX_CATALOG_BYTES=16384


def exact_sha(value):
    if not isinstance(value,str) or not SHA.fullmatch(value):
        raise ValueError("Invalid SHA")
    return value


def head(api):
    row=api(ROOT+"/git/ref/heads/"+BRANCH)
    if row["ref"]!="refs/heads/"+BRANCH or row["object"]["type"]!="commit":
        raise ValueError("Invalid branch")
    return exact_sha(row["object"]["sha"])


def complete_list(response,key,maximum):
    """Do not accept a partial list, duplicated pages or ambiguous evidence."""
    rows=response[key]
    if (not isinstance(rows,list) or len(rows)>maximum or
            type(response["total_count"]) is not int or response["total_count"]!=len(rows) or
            any(not isinstance(r,dict) for r in rows)):
        raise ValueError("Incomplete GitHub evidence")
    return rows


def request_parent(api,sha):
    commit=api(ROOT+"/commits/"+sha+"?per_page=2&page=1")
    if commit.get("sha")!=sha:
        raise ValueError("Wrong commit")
    parents,files=commit["parents"],commit["files"]
    if (not isinstance(parents,list) or len(parents)!=1 or
            not isinstance(files,list) or len(files)!=1 or
            files[0].get("filename")!=REQUEST or files[0].get("status") not in ("added","modified") or
            "previous_filename" in files[0]):
        raise ValueError("Not request-only")
    # GitHub's commits endpoint paginates file lists at the requested page
    # size. Exactly one file on a two-file first page is not a full page.
    return exact_sha(parents[0]["sha"]),commit


def collect_github(api,clock):
    tip=head(api);candidate=tip;chain=[]
    for _ in range(MAX_REQUEST_COMMITS+1):
        path=ROOT+"/actions/workflows/"+CI+"/runs?branch="+BRANCH+"&event=push&head_sha="+candidate+"&per_page=2"
        runs=complete_list(api(path),"workflow_runs",1)
        if runs:
            run=runs[0]
            if type(run.get("id")) is not int or run["id"]<=0:
                raise ValueError("Invalid CI ID")
            jobs=complete_list(api(ROOT+"/actions/runs/"+str(run["id"])+"/jobs?per_page=3"),"jobs",2)
            if not release_commit_verified(run,jobs,candidate,tip,list(reversed(chain)),clock()):
                raise ValueError("CI held")
            break
        if len(chain)==MAX_REQUEST_COMMITS:
            raise ValueError("Missing CI")
        candidate,commit=request_parent(api,candidate)
        chain.append(commit)
    else:
        raise ValueError("Missing CI")
    # The newest 12 runs can be a deliberate prefix of a much longer history.
    # Require the first page's count to agree with its expected prefix length.
    result=api(ROOT+"/actions/workflows/"+REST+"/runs?branch="+BRANCH+"&per_page="+str(MAX_RUNS))
    runs=result["workflow_runs"];count=result["total_count"]
    if type(count) is not int or count<0 or not isinstance(runs,list) or len(runs)!=min(count,MAX_RUNS):
        raise ValueError("Incomplete REST proof list")
    def jobs_for(run_id):
        return complete_list(api(ROOT+"/actions/runs/"+str(run_id)+"/jobs?per_page=6"),"jobs",5)
    proof=evaluate(runs,jobs_for,clock())
    return {"release_sha":candidate,"head_sha":tip,"request_commits":list(reversed(chain)),
            "ci_run":run,"ci_jobs":jobs,"rest_proof":proof}


def report(status,**kw):
    return {"status":status,"provider_requests":0,"db_reads":0,"db_writes":0,
            "promotion":False,"production_ready":False,"plays":[],**kw}


def run_operator(api,catalog_loader,transport_factory,*,clock=lambda:datetime.now(timezone.utc),
                 probe_tables=False,dashboard=False):
    """At most two private REST reads, only after all other gates succeed.

    Dashboard mode additionally requires the hosted private feed schema and
    permissions preflight. This is not signed-in browser acceptance.
    """
    if type(dashboard) is not bool or type(probe_tables) is not bool:
        return report("HOLD_OPERATOR_POLICY")
    try:
        git=collect_github(api,clock)
    except Exception:
        return report("HOLD_GITHUB_EVIDENCE")
    if not rest_verified(git["rest_proof"],clock(),git["head_sha"]):
        return report("HOLD_REST_RECOVERY")
    try:
        catalog=catalog_loader()
        fields={"expanded_schema","aligned_schema","metadata"}
        if dashboard:fields.add("private_research_schema")
        if not isinstance(catalog,dict) or set(catalog)!=fields:
            return report("HOLD_CATALOG_EVIDENCE")
        if not schema_verified(catalog["expanded_schema"],"expanded"):
            return report("HOLD_EXPANDED_SCHEMA")
        if not schema_verified(catalog["aligned_schema"],"aligned"):
            return report("HOLD_ALIGNED_SCHEMA")
        if dashboard and not private_research_schema_verified(catalog["private_research_schema"]):
            return report("HOLD_PRIVATE_RESEARCH_SCHEMA")
        quota=quota_readiness(catalog["metadata"],clock())
        if quota["status"]!="QUOTA_AND_BOARD_VERIFIED":
            return report("HOLD_BOARD_OR_QUOTA",quota_status=quota["status"])
        if head(api)!=git["head_sha"] or not rest_verified(git["rest_proof"],clock(),git["head_sha"]):
            return report("HOLD_CHANGED_OR_EXPIRED_EVIDENCE")
    except Exception:
        return report("HOLD_CATALOG_EVIDENCE")
    if probe_tables is not True:
        return report("READY_FOR_EXPLICIT_TABLE_PROBE",**({"private_research_schema":True} if dashboard else {}))
    try:
        # Transport construction itself performs no request.
        transport=transport_factory()
        session=PrivateTableProbe(transport,lambda:(git["rest_proof"],catalog["expanded_schema"],
            catalog["aligned_schema"]),clock=clock)
        proof=session.run()
    except Exception:
        return report("HOLD_PRIVATE_TABLE_REST")
    reads=proof["db_reads"]
    if proof["status"]!="PRIVATE_TABLE_REST_VERIFIED":
        return report("HOLD_PRIVATE_TABLE_REST",db_reads=reads)
    try:
        if head(api)!=git["head_sha"]:
            return report("HOLD_CHANGED_OR_EXPIRED_EVIDENCE",db_reads=reads)
        core={k:catalog[k] for k in ("expanded_schema","aligned_schema","metadata")}
        gate=readiness(**git,**core,table_probe=proof,now=clock())
        status=gate["status"];checks=gate["checks"]
        if dashboard:
            checks["private_research_schema"]=private_research_schema_verified(catalog["private_research_schema"])
            if not checks["private_research_schema"]:status="HOLD_PRIVATE_RESEARCH_SCHEMA"
            elif status=="READY_FOR_PRIVATE_SUPPLIED_SNAPSHOT_PILOT":
                status="READY_FOR_PRIVATE_DASHBOARD_PILOT"
        return report(status,db_reads=reads,checks=checks)
    except Exception:
        return report("HOLD_REVALIDATION",db_reads=reads)


def gh_api(path):
    # Keep any Supabase/provider credentials out of the GitHub CLI process.
    allowed=("PATH","HOME","USERPROFILE","GH_TOKEN","GITHUB_TOKEN","GH_CONFIG_DIR",
             "XDG_CONFIG_HOME","SYSTEMROOT","SSL_CERT_FILE","SSL_CERT_DIR")
    env={k:os.environ[k] for k in allowed if k in os.environ}
    raw=subprocess.check_output(["gh","api",path],timeout=15,stderr=subprocess.DEVNULL,env=env)
    if len(raw)>2_000_000:
        raise ValueError("GitHub evidence too large")
    return json.loads(raw)


def read_catalog(path):
    with open(path,"rb") as f:
        raw=f.read(MAX_CATALOG_BYTES+1)
    if len(raw)>MAX_CATALOG_BYTES:
        raise ValueError("Catalog evidence too large")
    return json.loads(raw)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--catalog-file",required=True,help="Private aggregate-only management SQL JSON bundle")
    parser.add_argument("--probe-tables",action="store_true",help="Explicitly allow two identifier-only REST reads")
    parser.add_argument("--dashboard",action="store_true",help="Also require the hosted private research schema/permissions preflight")
    args=parser.parse_args()
    outcome=run_operator(gh_api,lambda:read_catalog(args.catalog_file),
        lambda:ReceiptTransport(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY","")),
        probe_tables=args.probe_tables,dashboard=args.dashboard)
    print("NBA_V2_RECOVERY_OPERATOR",json.dumps(outcome,separators=(",",":"),allow_nan=False))
    if outcome["status"] not in ("READY_FOR_EXPLICIT_TABLE_PROBE","READY_FOR_PRIVATE_SUPPLIED_SNAPSHOT_PILOT","READY_FOR_PRIVATE_DASHBOARD_PILOT"):
        raise SystemExit(1)


if __name__=="__main__":
    main()
