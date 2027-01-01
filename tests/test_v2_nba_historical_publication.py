import unittest
from scripts.v2_nba_historical_publication import bind, COMMIT, RUN, WORKFLOW, JOB, REPO


class PublicationTests(unittest.TestCase):
    def setUp(self):
        self.run = dict(id=RUN, workflow_id=WORKFLOW, head_branch="main", status="completed", conclusion="success",
                        run_attempt=1, repository={"id": REPO}, head_repository={"id": REPO},
                        created_at="2026-12-29T23:34:15Z", updated_at="2026-12-29T23:43:16Z")
        self.jobs = {"jobs": [dict(id=JOB, name="publish", run_id=RUN, status="completed", conclusion="success")]}
        self.logs = (f"2026-12-29T23:43:12.936Z [main {COMMIT[:7]}] Record game simulator forecasts and final-score feedback\n"
                     f"2026-12-29T23:43:14.648Z 51b09d0..{COMMIT[:7]} HEAD -> main\n").encode()

    def test_publication(self):
        self.assertEqual(bind(self.run, self.jobs, self.logs, COMMIT)["commit"], COMMIT)

    def test_wrong_source_or_missing_push(self):
        for changes in ({"conclusion": "failure"}, {"run_attempt": 2}, {"head_branch": "prop-shop-v2"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                bind(dict(self.run, **changes), self.jobs, self.logs, COMMIT)
        with self.assertRaises(ValueError):
            bind(self.run, self.jobs, self.logs.splitlines()[0], COMMIT)
        with self.assertRaises(ValueError):
            bind(self.run, self.jobs, self.logs, "0"*40)
