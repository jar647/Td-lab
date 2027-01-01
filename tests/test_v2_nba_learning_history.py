import unittest
from scripts.v2_nba_learning_history import select_run, select_artifact, WORKFLOW, FIRST_CHAIN_RUN, ARTIFACT

def row(n, **change):
    return dict(id=FIRST_CHAIN_RUN+n, run_number=n+2, workflow_id=WORKFLOW,
                head_branch="prop-shop-v2", status="completed", conclusion="success", run_attempt=1) | change

def artifact(run, **change):
    return dict(id=123, name=ARTIFACT, expired=False, digest="sha256:"+"a"*64,
                created_at="2027-01-01T00:00:00Z", workflow_run={"id":run,"head_branch":"prop-shop-v2"}) | change

class LearningHistoryTest(unittest.TestCase):
    def test_select_latest(self):
        self.assertEqual(select_run({"workflow_runs":[row(0),row(2),row(1)]}),FIRST_CHAIN_RUN+2)
    def test_reject_wrong_or_ambiguous(self):
        for rs in ([],[row(0,head_branch="main")],[row(0,run_attempt=2)],[row(0),row(0)],[row(0,id=1)]):
            with self.subTest(rs=rs), self.assertRaises(ValueError): select_run({"workflow_runs":rs})
    def test_select_exact_artifact(self):
        a=artifact(FIRST_CHAIN_RUN)
        self.assertEqual(select_artifact({"artifacts":[a]},FIRST_CHAIN_RUN),a)
        for rs in ([],[a,a],[a|{"expired":True}],[a|{"digest":"unverified"}],[artifact(42)]):
            with self.subTest(rs=rs), self.assertRaises(ValueError): select_artifact({"artifacts":rs},FIRST_CHAIN_RUN)
