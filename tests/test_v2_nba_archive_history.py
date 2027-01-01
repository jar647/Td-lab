import hashlib
import pathlib
import tempfile
import unittest
import zipfile
from scripts.v2_nba_archive_history import latest, extract, ARCHIVE, ARCHIVE_WORKFLOW, FIRST_ARCHIVE_RUN, REPOSITORY
from scripts.v2_nba_candidate_grade_provenance import history_kind, HISTORY


def run(i, number):
    return dict(id=i, run_number=number, workflow_id=ARCHIVE_WORKFLOW, head_branch="prop-shop-v2",
                status="completed", conclusion="success", run_attempt=1, repository={"id": REPOSITORY},
                head_repository={"id": REPOSITORY}, head_sha="a"*40)


class ArchiveHistoryTests(unittest.TestCase):
    def test_latest_without_fallback(self):
        a, b = run(FIRST_ARCHIVE_RUN, 2), run(FIRST_ARCHIVE_RUN + 1, 3)
        self.assertEqual(latest({"workflow_runs": [a, b]}), b["id"])
        with self.assertRaises(ValueError):
            latest({"workflow_runs": [a, dict(b, run_attempt=2)]})
        with self.assertRaises(ValueError):
            latest({"workflow_runs": [run(FIRST_ARCHIVE_RUN - 1, 1)]})
        with self.assertRaises(ValueError):
            latest({"workflow_runs": [a, dict(b, run_number=2)]})

    def test_history_kind_is_explicit(self):
        self.assertEqual(history_kind({"name": HISTORY})[0], "pilot")
        self.assertEqual(history_kind({"name": ARCHIVE, "workflow_run": {"id": FIRST_ARCHIVE_RUN}})[0], "archive")
        with self.assertRaises(ValueError):
            history_kind({"name": ARCHIVE, "workflow_run": {"id": 9}})
        with self.assertRaises(ValueError):
            history_kind({"name": "untrusted"})

    def test_exact_archive_zip(self):
        with tempfile.TemporaryDirectory() as td:
            p = pathlib.Path(td)
            with zipfile.ZipFile(p/"archive.zip", "w") as z:
                z.writestr("observation-archive.json", '{"rows":[]}')
                z.writestr("../outside.json", "{}")
            meta = dict(name=ARCHIVE, expired=False, digest="sha256:"+hashlib.sha256((p/"archive.zip").read_bytes()).hexdigest())
            extract(p/"archive.zip", meta, p/"archive.json")
            self.assertEqual((p/"archive.json").read_text(), '{"rows":[]}')
            self.assertFalse((p/"outside.json").exists())
            with self.assertRaises(ValueError):
                extract(p/"archive.zip", dict(meta, digest="bad"), p/"wrong.json")
