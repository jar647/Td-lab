"""Authorize exactly one bounded REST readiness attempt from a deliberate
branch-only request commit. No credentials or networking in this module."""
import datetime as dt
import json
import re
import subprocess
from pathlib import Path

REQUEST = ".github/v2-nba-rest-probe-request.json"
BRANCH = "refs/heads/prop-shop-v2"
MAX_AGE = dt.timedelta(minutes=30)
ID = re.compile(r"[a-f0-9]{32}")
GAME_ID = re.compile(r"[1-9][0-9]{0,19}")

def parse_time(x):
    if not isinstance(x, str) or not x.endswith("Z"):
        raise ValueError("Invalid UTC request timestamp")
    t = dt.datetime.fromisoformat(x[:-1] + "+00:00")
    if t.utcoffset() != dt.timedelta(0):
        raise ValueError("Invalid UTC request timestamp")
    return t

def authorize(request, *, changed, ref, attempt, now):
    # A regular code push, tag, branch, re-run or expired request never enables
    # a live secret-bearing job. Do not retry a failed quota probe automatically.
    if ref != BRANCH or str(attempt) != "1" or changed != {REQUEST}:
        return False
    base={"schema", "request_id", "mode", "issued_at", "expires_at"}
    if not isinstance(request, dict) or set(request) not in (base,base|{"aligned_game_id"},base|{"expanded_entitlement"},base|{"expanded_entitlement","private_research"}):
        return False
    if request["schema"] != "nba-rest-probe-request-v1" or not isinstance(request["request_id"], str) or not ID.fullmatch(request["request_id"]) or request["mode"] not in ("metadata", "research_table", "dashboard_tables"):
        return False
    if "aligned_game_id" in request and (request["mode"]!="dashboard_tables" or
            not isinstance(request["aligned_game_id"],str) or not GAME_ID.fullmatch(request["aligned_game_id"])):
        return False
    if "expanded_entitlement" in request:
        proof=request["expanded_entitlement"]
        if request["mode"]!="dashboard_tables" or not isinstance(proof,dict) or set(proof)!={"source","path","query","verified_at","expires_at","entitled","core_units","expanded_units"}:
            return False
        if proof["source"] not in ("provider_documentation","provider_support") or proof["entitled"] is not True or type(proof["core_units"]) is not int or type(proof["expanded_units"]) is not int or proof["core_units"]!=1 or proof["expanded_units"]!=1:
            return False
    if "private_research" in request:
        research=request["private_research"]
        if not isinstance(research,dict) or set(research)!={"evidence_game_id"}:
            return False
        game=research["evidence_game_id"]
        if game is not None and (not isinstance(game,str) or not GAME_ID.fullmatch(game)):
            return False
    try:
        start, end = map(parse_time, (request["issued_at"], request["expires_at"]))
        return dt.timedelta(0) < end-start <= MAX_AGE and start <= now < end
    except (ValueError, TypeError, OverflowError):
        return False

def current_request(now):
    import os
    if os.environ.get("GITHUB_EVENT_NAME")!="push" or os.environ.get("GITHUB_REPOSITORY")!="jar647/Td-lab":return None
    # Checkout is shallow depth 2 and exactly the workflow triggering commit.
    # Restrict to first-parent diff; if a push modifies anything else, hold.
    parent_line=subprocess.check_output(["git","rev-list","--parents","-n","1","HEAD"],text=True).split()
    event=json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    if len(parent_line)!=2 or event.get("before")!=parent_line[1] or event.get("after")!=parent_line[0] or event.get("ref")!=BRANCH:return None
    # A shallow checkout may hide the parent of HEAD^, never the direct parent.
    changed=set(subprocess.check_output(["git","diff","--name-only","HEAD^","HEAD"],text=True).splitlines()) if len(parent_line)==2 else set()
    try:
        request=json.loads(Path(REQUEST).read_text()) if changed=={REQUEST} else None
    except (OSError,ValueError):
        request=None
    ok=authorize(request,changed=changed,ref=os.environ.get("GITHUB_REF"),attempt=os.environ.get("GITHUB_RUN_ATTEMPT"),
                 now=now)
    return request if ok else None

def main():
    import os
    try:request=current_request(dt.datetime.now(dt.timezone.utc))
    except (OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError):request=None
    ok=request is not None
    with open(os.environ["GITHUB_OUTPUT"],"a") as f:
        f.write("authorized="+str(ok).lower()+"\n")
        f.write("mode="+(request["mode"] if ok else "none")+"\n")
        f.write("aligned_authorized="+str(ok and "aligned_game_id" in request).lower()+"\n")
        f.write("expanded_authorized="+str(ok and "expanded_entitlement" in request).lower()+"\n")
    print("NBA_REST_PROBE_REQUEST",json.dumps({"authorized":ok,"mode":request["mode"] if ok else "none","provider_requests":0,"db_requests":0}))
if __name__=="__main__":
    main()

