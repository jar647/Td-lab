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
    if not isinstance(request, dict) or set(request) != {"schema", "request_id", "mode", "issued_at", "expires_at"}:
        return False
    if request["schema"] != "nba-rest-probe-request-v1" or not isinstance(request["request_id"], str) or not ID.fullmatch(request["request_id"]) or request["mode"] not in ("metadata", "research_table", "dashboard_tables"):
        return False
    try:
        start, end = map(parse_time, (request["issued_at"], request["expires_at"]))
        return dt.timedelta(0) < end-start <= MAX_AGE and start <= now < end
    except (ValueError, TypeError, OverflowError):
        return False

def main():
    import os
    # Checkout is shallow depth 2 and exactly the workflow triggering commit.
    # Restrict to first-parent diff; if a push modifies anything else, hold.
    changed = set(subprocess.check_output(["git","diff","--name-only","HEAD^","HEAD"], text=True).splitlines())
    try:
        request=json.loads(Path(REQUEST).read_text()) if changed=={REQUEST} else None
    except (OSError,ValueError):
        request=None
    ok=authorize(request,changed=changed,ref=os.environ.get("GITHUB_REF"),attempt=os.environ.get("GITHUB_RUN_ATTEMPT"),
                 now=dt.datetime.now(dt.timezone.utc))
    with open(os.environ["GITHUB_OUTPUT"],"a") as f:
        f.write("authorized="+str(ok).lower()+"\n")
        f.write("mode="+(request["mode"] if ok else "none")+"\n")
    print("NBA_REST_PROBE_REQUEST",json.dumps({"authorized":ok,"mode":request["mode"] if ok else "none","provider_requests":0,"db_requests":0}))
if __name__=="__main__":
    main()
