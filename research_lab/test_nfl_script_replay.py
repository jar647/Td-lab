"""Tests for the sequential game-script integration, not just allocation."""
import unittest
import numpy as np
import pandas as pd
from research_lab.nfl_script_replay import pools, workload, simulate, PHASES, STATES

class ScriptTests(unittest.TestCase):
    def fixture(self):
        rows=[]
        for phase in PHASES:
            for state,(runs,passes) in zip(STATES,[(1,4),(2,3),(4,1)]):
                for _ in range(20):
                    rows.append({"phase":phase,"state":state,"points":3,"run_plays":runs,"pass_plays":passes,"current_season":True})
        return pools(pd.DataFrame(rows))
    def test_state_changes_workload_not_total_plays(self):
        table=self.fixture()
        phase=np.array([2,2,2]);state=np.array([0,1,2]);pts=np.array([3,3,3]);u=np.array([.5,.5,.5])
        np.testing.assert_array_equal(workload(table,phase,state,pts,u,True),[[1,4],[2,3],[4,1]])
        neutral=workload(table,phase,state,pts,u,False)
        np.testing.assert_array_equal(neutral,np.tile(neutral[0],(3,1)))
        self.assertTrue(np.all(neutral.sum(axis=1)==5))
    def test_shared_scores_and_workload(self):
        reg=pd.DataFrame([{"team":t,"opp":o,"w":1.,"drives":10,"n0":0,"n3":10,"n6":0,"n7":0,"n8":0} for t,o in [("H","A"),("A","H")]])
        paired=pd.DataFrame({"w":[1.],"home_drives":[10],"away_drives":[10],"home_non":[14],"away_non":[0]})
        table=self.fixture()
        args=(reg,paired,table,"H","A",np.array([44.,30.]),2025)
        final,regulation,neutral,script=simulate(*args,1000,647)
        self.assertTrue(np.all(final==[44,30]))
        self.assertTrue(np.array_equal(final,regulation))
        self.assertTrue(np.all(neutral.sum(axis=2)==50))
        self.assertTrue(np.all(script.sum(axis=2)==50))
        self.assertFalse(np.array_equal(neutral,script))
        self.assertGreater(script[:,0,0].mean(),script[:,1,0].mean())
        for a,b in zip((final,regulation,neutral,script),simulate(*args,1000,647)):
            np.testing.assert_array_equal(a,b)
    def test_missing_template_fails_closed(self):
        with self.assertRaisesRegex(ValueError,"Missing legal workload"):
            workload({},np.array([2]),np.array([0]),np.array([3]),np.array([.5]),True)

if __name__=="__main__":unittest.main()
