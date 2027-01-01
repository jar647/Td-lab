"""Verify an exact pregame commit was published by the successful main CI run."""
import datetime as dt
import hashlib
import json
import re
import sys
from pathlib import Path

REPO = 1430189698
RUN = 52637850113
WORKFLOW = 446319660
JOB = 162892319436
COMMIT = "1270b05ba57e3ac4a929e6093815df041a921484"


def timestamp(value):
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00"))


def bind(run, jobs, logs, commit):
    if (commit != COMMIT or run.get("id") != RUN or run.get("workflow_id") != WORKFLOW
            or run.get("head_branch") != "main" or run.get("status") != "completed"
            or run.get("conclusion") != "success" or run.get("run_attempt") != 1
            or run.get("repository", {}).get("id") != REPO or run.get("head_repository", {}).get("id") != REPO):
        raise ValueError("Invalid trusted production publication run")
    matches = [j for j in jobs.get("jobs", []) if j.get("id") == JOB and j.get("name") == "publish"
               and j.get("run_id") == RUN and j.get("status") == "completed" and j.get("conclusion") == "success"]
    if len(matches) != 1:
        raise ValueError("Missing exact successful publisher")
    text = logs.decode("utf-8")
    commit_lines = [ln for ln in text.splitlines() if f"[main {COMMIT[:7]}] Record game simulator forecasts and final-score feedback" in ln]
    push = [ln for ln in text.splitlines() if re.search(r"\b[a-f0-9]{7,40}\.\." + COMMIT[:7] + r"\s+HEAD -> main\s*$", ln)]
    if len(commit_lines) != 1 or len(push) != 1:
        raise ValueError("No unique commit and push proof")
    committed, pushed = [ln.split()[0] for ln in (commit_lines[0], push[0])]
    completed = run["updated_at"]
    if not (timestamp(run["created_at"]) <= timestamp(committed) <= timestamp(pushed) <= timestamp(completed)):
        raise ValueError("Invalid publication chronology")
    return {"schema": "nba-v2-historical-pregame-publication-v1", "commit": COMMIT, "run_id": RUN,
            "job_id": JOB, "push_at": pushed, "workflow_completed_at": completed,
            "log_sha256": hashlib.sha256(logs).hexdigest()}


if __name__ == "__main__":
    run, jobs, logs, commit, out = sys.argv[1:]
    value = bind(json.loads(Path(run).read_text()), json.loads(Path(jobs).read_text()), Path(logs).read_bytes(), commit)
    with open(out, "x", encoding="utf-8") as f:
        json.dump(value, f, indent=2)
    print("NBA_HISTORICAL_PUBLICATION_VERIFIED", value["commit"], value["push_at"])
