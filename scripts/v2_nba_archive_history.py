"""Resolve a verified cumulative archive without fallback; verify exact ZIP bytes."""
import hashlib
import json
import pathlib
import sys
import zipfile

try:
    from scripts.v2_nba_candidate_grade_provenance import (ARCHIVE, ARCHIVE_WORKFLOW, FIRST_ARCHIVE_RUN,
        REPOSITORY, verify_run, select_artifact, positive, read, write, output)
except ModuleNotFoundError:
    from v2_nba_candidate_grade_provenance import (ARCHIVE, ARCHIVE_WORKFLOW, FIRST_ARCHIVE_RUN,
        REPOSITORY, verify_run, select_artifact, positive, read, write, output)

MAX_BYTES = 100 * 1024 * 1024


def latest(payload):
    rows = payload.get("workflow_runs")
    if not isinstance(rows, list) or not rows:
        raise ValueError("No successful archive history")
    for row in rows:
        if not positive(row.get("run_number")) or row.get("workflow_id") != ARCHIVE_WORKFLOW or row.get("head_branch") != "prop-shop-v2" or row.get("status") != "completed" or row.get("conclusion") != "success":
            raise ValueError("Unexpected archive run")
    result = max(rows, key=lambda r: r["run_number"])
    if sum(r["run_number"] == result["run_number"] for r in rows) != 1 or not positive(result.get("id")) or result["id"] < FIRST_ARCHIVE_RUN:
        raise ValueError("No unambiguous historically seeded archive")
    verify_run(result, ARCHIVE_WORKFLOW, result["id"])
    return result["id"]


def extract(zip_path, meta, out):
    p = pathlib.Path(zip_path)
    if (meta.get("name") != ARCHIVE or meta.get("expired") is not False or
        p.stat().st_size > MAX_BYTES or "sha256:" + hashlib.sha256(p.read_bytes()).hexdigest() != meta.get("digest")):
        raise ValueError("Archive ZIP provenance or digest mismatch")
    with zipfile.ZipFile(p) as z:
        entries = [f for f in z.infolist() if f.filename == "observation-archive.json" and not f.is_dir()]
        if len(entries) != 1 or entries[0].file_size > MAX_BYTES:
            raise ValueError("Missing or ambiguous archive JSON")
        with open(out, "xb") as f:
            f.write(z.read(entries[0]))


if __name__ == "__main__":
    mode, *args = sys.argv[1:]
    if mode == "run":
        output("run_id", latest(json.load(sys.stdin)))
    elif mode == "artifact":
        run_path, artifacts_path, run_id, out = args
        run = verify_run(read(run_path), ARCHIVE_WORKFLOW, int(run_id))
        if run["id"] < FIRST_ARCHIVE_RUN:
            raise ValueError("Archive predates historical import")
        metadata = select_artifact(read(artifacts_path), run, ARCHIVE)
        write(out, metadata)
        output("artifact_id", metadata["id"])
    elif mode == "extract":
        extract(args[0], read(args[1]), args[2])
    else:
        raise ValueError("Unsupported archive history operation")
