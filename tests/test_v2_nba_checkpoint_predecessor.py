import unittest
from scripts.v2_nba_checkpoint_predecessor import select, BOOTSTRAP

def run(id, num, **overrides):
    return dict(id=id, run_number=num, workflow_id=42, head_branch="prop-shop-v2",
                status="completed", conclusion="success", run_attempt=1, **{}) | overrides

class CheckpointPredecessorTests(unittest.TestCase):
    def call(self, rows, num=4, attempt=1):
        return select({"workflow_runs": rows}, BOOTSTRAP + 10, num, attempt, 42)

    def test_latest_not_list_order(self):
        self.assertEqual(self.call([run(BOOTSTRAP,1),run(BOOTSTRAP+2,3),run(BOOTSTRAP+1,2)]), BOOTSTRAP+2)

    def test_unavailable(self):
        with self.assertRaises(ValueError): self.call([])

    def test_wrong_workflow_or_branch(self):
        for key, value in [("workflow_id", 0),("head_branch","main"),("conclusion","failure")]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.call([run(BOOTSTRAP,1,**{key:value})])

    def test_stale_or_replay(self):
        for rows, num, attempt in [( [run(BOOTSTRAP,1)],4,2),([run(BOOTSTRAP,1)],1,1),
                                    ([run(BOOTSTRAP,1,run_attempt=2)],4,1),
                                    ([run(BOOTSTRAP-1,1)],4,1),
                                    ([run(BOOTSTRAP,1),run(BOOTSTRAP+2,1)],4,1)]:
            with self.subTest(rows=rows), self.assertRaises(ValueError): self.call(rows,num,attempt)
