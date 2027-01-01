"""Select a successful prior run of this exact workflow, never silently roll back."""
import json
import os
import sys

BOOTSTRAP = 53077036134

def select(payload, current_id, current_number, current_attempt, workflow_id):
    if current_attempt != 1:
        raise ValueError("Checkpoint workflow reruns are disabled; start a new run")
    runs = payload.get("workflow_runs")
    if not isinstance(runs, list) or not runs:
        raise ValueError("No successful checkpoint predecessor")
    for run in runs:
        if (run.get("workflow_id") != workflow_id or run.get("head_branch") != "prop-shop-v2"
                or run.get("status") != "completed" or run.get("conclusion") != "success"
                or not isinstance(run.get("run_number"), int) or not isinstance(run.get("id"), int)):
            raise ValueError("Unexpected checkpoint run history")
    latest = max(runs, key=lambda r: r["run_number"])
    if (latest["id"] == current_id or latest["run_number"] >= current_number
            or latest["id"] < BOOTSTRAP or latest.get("run_attempt") != 1):
        raise ValueError("Stale or ambiguous checkpoint run")
    if sum(r["run_number"] == latest["run_number"] for r in runs) != 1:
        raise ValueError("Ambiguous checkpoint predecessor")
    return latest["id"]

if __name__ == "__main__":
    target = select(json.load(sys.stdin), int(os.environ["GITHUB_RUN_ID"]),
                    int(os.environ["GITHUB_RUN_NUMBER"]), int(os.environ["GITHUB_RUN_ATTEMPT"]),
                    int(os.environ["CHECKPOINT_WORKFLOW_ID"]))
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
        out.write(f"run_id={target}\n")
    print(f"NBA_CHECKPOINT_PREDECESSOR {target}")
