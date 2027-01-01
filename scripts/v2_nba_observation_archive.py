"""Select exact successful grading artifacts and verify ZIP bytes before reuse."""
import hashlib
import json
import pathlib
import sys
import zipfile

try:
    from scripts.v2_nba_candidate_grade_provenance import verify_run, select_artifact, positive
except ModuleNotFoundError:
    from v2_nba_candidate_grade_provenance import verify_run, select_artifact, positive

GRADE_WORKFLOW = 476310192
GRADE_ARTIFACT = "nba-v2-prospective-candidate-grade-evidence"
REQUIRED = {
    "live-capture-meta.json", "live-history-meta.json", "reverified-publication.json",
    "outcome.json", "candidate-grade.json", "observations.json",
    "target/nba-v2-prospective-receipt.json", "target/learning-sidecar.json",
}
MAX_BYTES = 100 * 1024 * 1024


def ids(payload):
    if not isinstance(payload, dict) or set(payload) != {"grade_run_ids"}:
        raise ValueError("Invalid archive request")
    rows = payload["grade_run_ids"]
    if not isinstance(rows, list) or len(rows) > 100 or not all(positive(x) for x in rows) or len(set(rows)) != len(rows):
        raise ValueError("Invalid or duplicate grading run IDs")
    return rows


def append_only(previous, current):
    a, b = ids(previous), ids(current)
    if b[:len(a)] != a:
        raise ValueError("Existing grading run IDs cannot be removed or reordered")
    return b


def read(path):
    return json.loads(pathlib.Path(path).read_text(encoding="utf-8"))


def unpack(path, metadata, destination):
    data = pathlib.Path(path)
    if data.stat().st_size > MAX_BYTES or "sha256:" + hashlib.sha256(data.read_bytes()).hexdigest() != metadata["digest"]:
        raise ValueError("Grading ZIP byte digest mismatch")
    target = pathlib.Path(destination)
    with zipfile.ZipFile(data) as z:
        entries = [f for f in z.infolist() if not f.is_dir()]
        names = {f.filename for f in entries}
        if len(entries) != len(names) or names != REQUIRED or sum(f.file_size for f in entries) > MAX_BYTES:
            raise ValueError("Unexpected grading artifact contents")
        for name in sorted(REQUIRED):
            output = target / name
            output.parent.mkdir(parents=True, exist_ok=True)
            with output.open("xb") as f:
                f.write(z.read(name))


if __name__ == "__main__":
    mode, *args = sys.argv[1:]
    if mode == "list":
        for run_id in append_only(read(args[0]), read(args[1])):
            print(run_id)
    elif mode == "select":
        r, a, run_id, out = args
        artifact = select_artifact(read(a), verify_run(read(r), GRADE_WORKFLOW, int(run_id)), GRADE_ARTIFACT)
        with open(out, "x", encoding="utf-8") as f:
            json.dump(artifact, f, indent=2)
        print(artifact["id"])
    elif mode == "unpack":
        unpack(args[0], read(args[1]), args[2])
    else:
        raise ValueError("Unsupported archive operation")
