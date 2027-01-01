"""Fail closed when grading a prospective NBA capture artifact."""
import json
import os
import re
import sys

CAPTURE_WORKFLOW = 476108468
HISTORY_WORKFLOW = 476293917
BRANCH = "prop-shop-v2"
REPOSITORY = 1430189698
CAPTURE = "nba-v2-independent-prospective-receipt"
PUBLICATION = "nba-v2-learning-publication-evidence"
HISTORY = "nba-v2-cohort-incremental-evidence"
ARCHIVE = "nba-v2-cumulative-observation-evidence"
ARCHIVE_WORKFLOW = 476344044
FIRST_ARCHIVE_RUN = 53089531136


def history_kind(saved):
    name = saved.get('name')
    if name == ARCHIVE:
        if not positive(saved.get('workflow_run', {}).get('id')) or saved['workflow_run']['id'] < FIRST_ARCHIVE_RUN:
            raise ValueError('Archive predates historical import')
        return 'archive', ARCHIVE_WORKFLOW, ARCHIVE
    if name == HISTORY:
        return 'pilot', HISTORY_WORKFLOW, HISTORY
    raise ValueError('Unsupported history artifact')


def positive(value):
    return type(value) is int and value > 0


def verify_run(run, workflow, run_id):
    if (not positive(run_id) or run.get("id") != run_id
            or run.get("workflow_id") != workflow or run.get("head_branch") != BRANCH
            or run.get("status") != "completed" or run.get("conclusion") != "success"
            or run.get("run_attempt") != 1
            or run.get("repository", {}).get("id") != REPOSITORY
            or run.get("head_repository", {}).get("id") != REPOSITORY
            or not re.fullmatch(r"[a-f0-9]{40}", run.get("head_sha", ""))):
        raise ValueError("Invalid or ambiguous workflow run")
    return run


def select_artifact(payload, run, name):
    matches = [a for a in payload.get("artifacts", []) if a.get("name") == name]
    if len(matches) != 1:
        raise ValueError("Missing or ambiguous " + name)
    a = matches[0]
    w = a.get("workflow_run", {})
    if (not positive(a.get("id")) or a.get("expired") is not False
            or not re.fullmatch(r"sha256:[a-f0-9]{64}", a.get("digest", ""))
            or not isinstance(a.get("created_at"), str) or not a["created_at"]
            or w.get("id") != run["id"] or w.get("head_branch") != BRANCH
            or w.get("head_sha") != run["head_sha"]
            or w.get("repository_id") != REPOSITORY
            or w.get("head_repository_id") != REPOSITORY):
        raise ValueError("Invalid artifact provenance: " + name)
    return a


def same_artifact(saved, actual):
    for field in ("id", "name", "digest", "created_at", "workflow_run"):
        if saved.get(field) != actual.get(field):
            raise ValueError("Artifact identity changed: " + field)
    if saved.get("expired") is not False or actual.get("expired") is not False:
        raise ValueError("Expired artifact")


def request_id(payload):
    if not isinstance(payload, dict) or set(payload) != {'capture_run_id'}:
        raise ValueError('Invalid explicit grading request')
    value = payload['capture_run_id']
    if value is not None and not positive(value):
        raise ValueError('Invalid requested capture run')
    return value


def read(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write(path, value):
    with open(path, "x", encoding="utf-8") as f:
        json.dump(value, f, indent=2)


def output(name, value):
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
        out.write(f"{name}={value}\n")


if __name__ == "__main__":
    mode, *args = sys.argv[1:]
    if mode == "request":
        run_id = request_id(read(args[0]))
        if run_id is not None:
            output("run_id", run_id)
    elif mode == "capture":
        run_path, artifacts_path, run_id, capture_out = args
        run = verify_run(read(run_path), CAPTURE_WORKFLOW, int(run_id))
        artifacts = read(artifacts_path)
        capture = select_artifact(artifacts, run, CAPTURE)
        publication = select_artifact(artifacts, run, PUBLICATION)
        if capture["id"] == publication["id"]:
            raise ValueError("Capture and publication artifacts must be distinct")
        write(capture_out, capture)
        output("capture_run", run["id"])
    elif mode == "history-id":
        saved, capture_meta, live_capture = map(read, args)
        same_artifact(capture_meta, live_capture)
        run_id = saved.get("workflow_run", {}).get("id")
        if not positive(run_id):
            raise ValueError("Invalid saved history run")
        kind, _, _ = history_kind(saved)
        output("history_run", run_id)
        output("history_kind", kind)
    elif mode == "history":
        run_path, artifacts_path, run_id, saved_path, live_out = args
        saved = read(saved_path)
        _, workflow, name = history_kind(saved)
        run = verify_run(read(run_path), workflow, int(run_id))
        a = select_artifact(read(artifacts_path), run, name)
        same_artifact(saved, a)
        write(live_out, a)
    else:
        raise ValueError("Unknown provenance mode")
