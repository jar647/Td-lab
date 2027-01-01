"""Select the latest successful pilot history and its exact immutable artifact."""
import json
import os
import re
import sys

WORKFLOW = 476293917
FIRST_CHAIN_RUN = 53077532230
ARTIFACT = "nba-v2-cohort-incremental-evidence"

def select_run(payload):
    rows = payload.get("workflow_runs")
    if not isinstance(rows, list) or not rows:
        raise ValueError("No verified history run")
    for row in rows:
        if (row.get("workflow_id") != WORKFLOW or row.get("head_branch") != "prop-shop-v2"
                or row.get("status") != "completed" or row.get("conclusion") != "success"
                or not isinstance(row.get("id"), int) or not isinstance(row.get("run_number"), int)):
            raise ValueError("Unexpected checkpoint workflow history")
    latest = max(rows, key=lambda r: r["run_number"])
    if (latest["id"] < FIRST_CHAIN_RUN or latest.get("run_attempt") != 1
            or sum(r["run_number"] == latest["run_number"] for r in rows) != 1):
        raise ValueError("No unambiguous chain-enabled history")
    return latest["id"]

def select_artifact(payload, run_id):
    matches = [a for a in payload.get("artifacts", []) if a.get("name") == ARTIFACT]
    if len(matches) != 1:
        raise ValueError("Missing or ambiguous checkpoint artifact")
    a = matches[0]
    if (not isinstance(a.get("id"), int) or a.get("expired") is not False
            or a.get("workflow_run", {}).get("id") != run_id
            or a["workflow_run"].get("head_branch") != "prop-shop-v2"
            or not re.fullmatch(r"sha256:[0-9a-f]{64}", a.get("digest", ""))
            or not a.get("created_at")):
        raise ValueError("Invalid history artifact provenance")
    return a

if __name__ == "__main__":
    payload = json.load(sys.stdin)
    if sys.argv[1] == "run":
        run_id = select_run(payload)
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
            out.write(f"run_id={run_id}\n")
        print(f"NBA_LEARNING_HISTORY_RUN {run_id}")
    elif sys.argv[1] == "artifact":
        a = select_artifact(payload, int(sys.argv[2]))
        with open(sys.argv[3], "x", encoding="utf-8") as out:
            json.dump(a, out)
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
            out.write(f"artifact_id={a['id']}\n")
        print(f"NBA_LEARNING_HISTORY_ARTIFACT {a['id']}")
    else:
        raise ValueError("Invalid history selection mode")
