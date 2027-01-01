"""V2 launch readiness diagnostics. No provider call, write or promotion.

The metadata input must be obtained through authenticated management/REST
sources; hashes and metadata do not prove betting calibration. An operator
must deliberately authorize each subsequent live action.
"""
from datetime import datetime,timedelta,timezone
import math
import re
import uuid
from scripts.v2_market_contracts import aware
from scripts.nba_crossbook_coverage_probe import stamp
from scripts.v2_nba_expanded_capture import TABLE as EXPANDED_TABLE
from scripts.v2_nba_private_receipts import TABLE as ALIGNED_TABLE
from scripts.propline_store import StoreUnavailable
from scripts.v2_nba_rest_probe_request import REQUEST as PROBE_REQUEST
from scripts.v2_nba_rest_proof import rest_verified

SPORTS={"basketball_nba","football_nfl"}
CI_PATH=".github/workflows/v2-pricing-tests.yml"
BRANCH="prop-shop-v2"
REPO="jar647/Td-lab"
REQUIRED_JOBS={"test","expanded-capture-sql"}
MAX_METADATA_AGE=timedelta(seconds=60)
MAX_BOARD_AGE=timedelta(minutes=5)
RESERVE=.20
PATHS=((EXPANDED_TABLE+"?select=capture_id&limit=1","capture_id"),
       (ALIGNED_TABLE+"?select=receipt_digest&limit=1","receipt_digest"))


def schema_verified(row,kind):
    if kind not in ("expanded","aligned"):
        return False
    marker="validator_present" if kind=="expanded" else "stamp_present"
    return (isinstance(row,dict) and set(row)=={"status","table_present",marker,"permissions_verified","promotion"}
        and row["status"]==kind.upper()+"_SCHEMA_VERIFIED"
        and all(row[k] is True for k in ("table_present",marker,"permissions_verified"))
        and row["promotion"] is False)


def ci_verified(run,jobs,sha,now):
    """Authenticated Actions metadata for the exact release commit, not logs."""
    if not isinstance(sha,str) or not re.fullmatch(r"[a-f0-9]{40}",sha) or not aware(now):
        return False
    if (not isinstance(run,dict) or run.get("head_sha")!=sha or run.get("head_branch")!=BRANCH
            or run.get("event")!="push" or run.get("path")!=CI_PATH or type(run.get("run_attempt")) is not int
            or run["run_attempt"]!=1 or run.get("status")!="completed" or run.get("conclusion")!="success"
            or not isinstance(run.get("repository"),dict) or run["repository"].get("full_name")!=REPO
            or not isinstance(run.get("head_repository"),dict) or run["head_repository"].get("full_name")!=REPO or type(run.get("id")) is not int):
        return False
    finished=stamp(run.get("updated_at"))
    if not finished or not timedelta(0)<=now-finished<=timedelta(hours=48):
        return False
    if not isinstance(jobs,list) or len(jobs)!=len(REQUIRED_JOBS) or any(not isinstance(j,dict) for j in jobs):
        return False
    if {j.get("name") for j in jobs}!=REQUIRED_JOBS:
        return False
    return all(j.get("run_id")==run["id"] and j.get("head_sha")==sha and
               j.get("status")=="completed" and j.get("conclusion")=="success" for j in jobs)


def release_commit_verified(run,jobs,tested_sha,head_sha,request_commits,now):
    """Allow only a short, complete chain of request-file-only commits.

    Commit objects must be taken from authenticated GitHub commit metadata,
    in oldest-to-newest order. A merge, other changed path, incomplete diff,
    unrecognized status or disconnected parent cannot inherit test approval.
    """
    if not ci_verified(run,jobs,tested_sha,now):
        return False
    if not isinstance(head_sha,str) or not re.fullmatch(r"[a-f0-9]{40}",head_sha):
        return False
    if not isinstance(request_commits,(list,tuple)) or len(request_commits)>4:
        return False
    previous=tested_sha
    seen={previous}
    for commit in request_commits:
        if not isinstance(commit,dict):
            return False
        sha,parents,files=commit.get("sha"),commit.get("parents"),commit.get("files")
        if (not isinstance(sha,str) or not re.fullmatch(r"[a-f0-9]{40}",sha) or sha in seen
                or not isinstance(parents,list) or len(parents)!=1
                or not isinstance(parents[0],dict) or parents[0].get("sha")!=previous
                or not isinstance(files,list) or len(files)!=1 or not isinstance(files[0],dict)):
            return False
        change=files[0]
        if (change.get("filename")!=PROBE_REQUEST or change.get("status") not in ("added","modified")
                or "previous_filename" in change):
            return False
        seen.add(sha)
        previous=sha
    return previous==head_sha


def quota_readiness(metadata,now):
    """Fail closed on stale/unknown quota. No inference from an expired reset."""
    result={"status":"QUOTA_METADATA_INVALID","board_fresh":False,"quota_current":False,
            "above_reserve":False,"provider_requests":0}
    if not aware(now) or not isinstance(metadata,dict) or set(metadata)!={"observed_at","manifests","refresh_states"}:
        return result
    t=stamp(metadata["observed_at"])
    if not t or not timedelta(0)<=now-t<=MAX_METADATA_AGE:
        return {**result,"status":"QUOTA_METADATA_STALE"}
    manifests,states=metadata["manifests"],metadata["refresh_states"]
    if not isinstance(manifests,list) or not isinstance(states,list):
        return result
    def by_sport(rows,fields):
        if any(not isinstance(r,dict) or set(r)!=fields or r.get("sport") not in SPORTS for r in rows):
            raise ValueError("Invalid metadata row")
        result={r["sport"]:r for r in rows}
        if len(result)!=len(rows) or set(result)!=SPORTS:
            raise ValueError("Incomplete shared metadata")
        return result
    try:
        boards=by_sport(manifests,{"sport","fetched_at","quote_count","quota"})
        refresh=by_sport(states,{"sport","status","next_due_at","attempted_at"})
        fetched={k:stamp(v["fetched_at"]) for k,v in boards.items()}
        if any(not x or x>t for x in fetched.values()) or any(type(x["quote_count"]) is not int or x["quote_count"]<0 for x in manifests):
            return result
        nba=boards["basketball_nba"]
        fresh=now-fetched["basketball_nba"]<=MAX_BOARD_AGE and nba["quote_count"]>0
        result["board_fresh"]=fresh
        for r in refresh.values():
            attempted,due=stamp(r["attempted_at"]),stamp(r["next_due_at"])
            if not attempted or attempted>t or not due or not isinstance(r["status"],str):
                return result
            if r["status"]!="ok" and due>now:
                return {**result,"status":"SHARED_REFRESH_COOLDOWN"}
        # Use the latest shared quota sample, never the more generous sport.
        newest=max(fetched.values())
        latest=[boards[k]["quota"] for k in SPORTS if fetched[k]==newest]
        if any(x!=latest[0] for x in latest):return result
        q=latest[0]
        if not isinstance(q,dict) or set(q)!={"limit","used","remaining","reset"} or any(type(v) is not int for v in q.values()):
            return result
        l,u,r,z=(q[k] for k in ("limit","used","remaining","reset"))
        if not (l>0 and 0<=u<=l and 0<=r<=l and u+r==l):
            return result
        if not now.timestamp()<z<=now.timestamp()+26*3600 or now-newest>MAX_BOARD_AGE:
            return {**result,"status":"QUOTA_EXPIRED_OR_STALE"}
        result["quota_current"]=True
        if r-1<=math.ceil(l*RESERVE):
            return {**result,"status":"QUOTA_RESERVE_HELD"}
        result["above_reserve"]=True
        return {**result,"status":"QUOTA_AND_BOARD_VERIFIED" if fresh else "NBA_BOARD_STALE"}
    except (ValueError,TypeError,AttributeError,KeyError,OverflowError):
        return result


class PrivateTableProbe:
    """One explicit post-schema session, at most two identifier-only GETs."""
    def __init__(self,transport,authorize,clock=lambda:datetime.now(timezone.utc)):
        if not callable(authorize) or not callable(clock):raise ValueError("Recovery authorization required")
        self.transport=transport;self.authorize=authorize;self.clock=clock;self.closed=False
    def run(self):
        if self.closed:raise StoreUnavailable("Private table probe closed")
        self.closed=True;reads=0
        out={"status":"PRIVATE_TABLE_PROBE_HELD","expanded_rest_verified":False,"aligned_rest_verified":False,
             "db_reads":0,"db_writes":0,"provider_requests":0,"promotion":False}
        try:
            proof,expanded,aligned=self.authorize()
            if not(rest_verified(proof,self.clock()) and schema_verified(expanded,"expanded") and schema_verified(aligned,"aligned")):
                return {**out,"status":"PRIVATE_TABLE_PREFLIGHT_HELD"}
            for (path,key),flag in zip(PATHS,("expanded_rest_verified","aligned_rest_verified")):
                if not rest_verified(proof,self.clock()):raise ValueError("Expired recovery proof")
                reads+=1
                rows=self.transport.bounded_request(path,limit=2048)
                if not isinstance(rows,list) or len(rows)>1:raise ValueError("Malformed identifier response")
                for row in rows:
                    if not isinstance(row,dict) or set(row)!={key} or not isinstance(row[key],str):
                        raise ValueError("Malformed identifier response")
                    if key=="capture_id" and str(uuid.UUID(row[key]))!=row[key]:raise ValueError("Invalid capture ID")
                    if key=="receipt_digest" and not re.fullmatch(r"[a-f0-9]{64}",row[key]):raise ValueError("Invalid digest")
                out[flag]=True
            verified_at=self.clock()
            if not rest_verified(proof,verified_at):raise ValueError("Expired recovery proof")
            out.update(status="PRIVATE_TABLE_REST_VERIFIED",verified_at=verified_at.isoformat(),proof_run_id=proof["proof_run_id"])
        except Exception:
            # 402, permission errors or unexpected responses terminate the
            # entire session. No retry or subsequent read.
            pass
        return {**out,"db_reads":reads}


def readiness(*,release_sha,ci_run,ci_jobs,rest_proof,expanded_schema,aligned_schema,
              table_probe,metadata,now,head_sha=None,request_commits=()):
    head_sha=release_sha if head_sha is None else head_sha
    probe_time=stamp(table_probe.get("verified_at")) if isinstance(table_probe,dict) else None
    checks={"regression":release_commit_verified(ci_run,ci_jobs,release_sha,head_sha,request_commits,now),
            "rest_recovery":rest_verified(rest_proof,now,head_sha),
            "expanded_schema":schema_verified(expanded_schema,"expanded"),
            "aligned_schema":schema_verified(aligned_schema,"aligned"),
            "private_table_rest":isinstance(table_probe,dict) and
                table_probe.get("status")=="PRIVATE_TABLE_REST_VERIFIED" and
                table_probe.get("expanded_rest_verified") is True and table_probe.get("aligned_rest_verified") is True and
                table_probe.get("db_reads")==2 and table_probe.get("db_writes")==0 and
                table_probe.get("provider_requests")==0 and table_probe.get("promotion") is False and
                isinstance(rest_proof,dict) and table_probe.get("proof_run_id")==rest_proof.get("proof_run_id") and
                aware(now) and probe_time is not None and timedelta(0)<=now-probe_time<=timedelta(minutes=15) and
                rest_verified(rest_proof,probe_time,head_sha)}
    quota=quota_readiness(metadata,now)
    checks["fresh_board_and_quota"]=quota["status"]=="QUOTA_AND_BOARD_VERIFIED"
    stages=(("regression","HOLD_REGRESSION"),("rest_recovery","HOLD_REST_RECOVERY"),
            ("expanded_schema","HOLD_EXPANDED_SCHEMA"),("aligned_schema","HOLD_ALIGNED_SCHEMA"),
            ("private_table_rest","HOLD_PRIVATE_TABLE_REST"),("fresh_board_and_quota","HOLD_BOARD_OR_QUOTA"))
    status=next((reason for key,reason in stages if not checks[key]),"READY_FOR_PRIVATE_SUPPLIED_SNAPSHOT_PILOT")
    return {"status":status,"checks":checks,"quota":quota,"provider_requests":0,"db_requests":0,
            "promotion":False,"production_ready":False,"plays":[]}
