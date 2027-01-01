import copy
import hashlib
import pathlib
import tempfile
import warnings
import zipfile
import unittest

from scripts.v2_nba_candidate_grade_provenance import (
    CAPTURE, PUBLICATION, HISTORY, CAPTURE_WORKFLOW, HISTORY_WORKFLOW,
    REPOSITORY, BRANCH, verify_run, select_artifact, same_artifact, request_id,
    unpack_exact, CAPTURE_FILES, PUBLICATION_FILES,
)


def fixture(workflow=CAPTURE_WORKFLOW, name=CAPTURE):
    run = dict(id=909, workflow_id=workflow, head_branch=BRANCH, status="completed",
               conclusion="success", run_attempt=1, repository={"id": REPOSITORY},
               head_repository={"id": REPOSITORY}, head_sha="a"*40)
    a = dict(id=1009, name=name, expired=False, digest="sha256:"+"b"*64,
             created_at="2027-01-01T20:00:00Z",
             workflow_run=dict(id=909, head_branch=BRANCH, head_sha="a"*40,
                               repository_id=REPOSITORY, head_repository_id=REPOSITORY))
    return run, a


class ProvenanceTests(unittest.TestCase):
    def test_explicit_branch_request(self):
        self.assertIsNone(request_id({'capture_run_id': None}))
        self.assertEqual(request_id({'capture_run_id': 909}), 909)
        for invalid in ({}, {'capture_run_id': True}, {'capture_run_id': '909'},
                        {'capture_run_id': -1}, {'capture_run_id': 909, 'other': 1}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                request_id(invalid)

    def test_capture_and_publication(self):
        run, a = fixture()
        b = dict(a, id=1010, name=PUBLICATION)
        rows = {"artifacts": [a, b]}
        self.assertEqual(verify_run(run, CAPTURE_WORKFLOW, 909), run)
        self.assertEqual(select_artifact(rows, run, CAPTURE), a)
        self.assertEqual(select_artifact(rows, run, PUBLICATION), b)

    def test_reject_wrong_run(self):
        run, _ = fixture()
        for field, wrong in (("head_branch", "main"), ("workflow_id", HISTORY_WORKFLOW),
                             ("conclusion", "failure"), ("status", "in_progress"),
                             ("run_attempt", 2), ("head_sha", "bad"),
                             ("head_repository", {"id": 1}), ("id", 910)):
            with self.subTest(field=field), self.assertRaises(ValueError):
                verify_run(dict(run, **{field: wrong}), CAPTURE_WORKFLOW, 909)

    def test_reject_ambiguous_or_expired(self):
        run, a = fixture()
        for rows in ([], [a, a], [dict(a, expired=True)],
                     [dict(a, digest="bad")], [dict(a, workflow_run={})]):
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                select_artifact({"artifacts": rows}, run, CAPTURE)

    def test_reject_wrong_source(self):
        run, a = fixture()
        for field, wrong in (("id", 12), ("head_sha", "c"*40),
                             ("head_branch", "main"), ("head_repository_id", 12)):
            changed = copy.deepcopy(a)
            changed["workflow_run"][field] = wrong
            with self.subTest(field=field), self.assertRaises(ValueError):
                select_artifact({"artifacts": [changed]}, run, CAPTURE)

    def test_exact_capture_and_publication_bytes(self):
        for name, required in ((CAPTURE, CAPTURE_FILES), (PUBLICATION, PUBLICATION_FILES)):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
                root = pathlib.Path(directory)
                archive = root / "bundle.zip"
                with zipfile.ZipFile(archive, "w") as z:
                    for entry in required:
                        z.writestr(entry, "{}")
                _, a = fixture(name=name)
                a["digest"] = "sha256:" + hashlib.sha256(archive.read_bytes()).hexdigest()
                unpack_exact(archive, a, root / "ok")
                self.assertEqual({p.name for p in (root / "ok").iterdir()}, required)
                with self.assertRaises(ValueError):
                    unpack_exact(archive, dict(a, digest="sha256:"+"0"*64), root / "bad")
                with self.assertRaises(ValueError):
                    unpack_exact(archive, dict(a, expired=True), root / "expired")
                for extra in ("../escape.json", sorted(required)[0]):
                    with warnings.catch_warnings():
                        warnings.simplefilter("ignore", UserWarning)
                        with zipfile.ZipFile(archive, "w") as z:
                            for entry in required:
                                z.writestr(entry, "{}")
                            z.writestr(extra, "{}")
                    digest = "sha256:" + hashlib.sha256(archive.read_bytes()).hexdigest()
                    with self.assertRaises(ValueError):
                        unpack_exact(archive, dict(a, digest=digest), root / "extra")
                self.assertFalse((root / "escape.json").exists())

    def test_history_metadata_must_match(self):
        run, a = fixture(HISTORY_WORKFLOW, HISTORY)
        verify_run(run, HISTORY_WORKFLOW, 909)
        actual = select_artifact({"artifacts": [a]}, run, HISTORY)
        same_artifact(copy.deepcopy(a), actual)
        for field, wrong in (("id", 1010), ("digest", "sha256:"+"d"*64),
                             ("created_at", "2027-01-02T20:00:00Z"), ("expired", True)):
            with self.subTest(field=field), self.assertRaises(ValueError):
                same_artifact(dict(a, **{field: wrong}), actual)


if __name__ == "__main__":
    unittest.main()
