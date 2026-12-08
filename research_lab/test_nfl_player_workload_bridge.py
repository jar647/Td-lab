"""Conservation and reproducibility checks for player opportunity allocation."""
import unittest
import numpy as np
from research_lab.nfl_player_workload_bridge import allocate

class BridgeTests(unittest.TestCase):
    def evidence(self):
        return {"attempt_ratio":.94,"carry_ratio":.98,"target_ratio":.91,
                "attempt_share":np.array([.95,.0,.05]),
                "carry_share":np.array([.15,.7,.15]),
                "target_share":np.array([.0,.75,.25]),
                "catch_rate":np.array([.0,.67,.6])}
    def test_100k_conserved(self):
        plays=np.random.default_rng(647).integers(0,60,size=(100000,2))
        result=allocate(plays,self.evidence())
        a,c,t,r=[result[k] for k in ("attempts","carries","targets","receptions")]
        self.assertTrue(np.all(a.sum(axis=1)<=plays[:,1]))
        self.assertTrue(np.all(c.sum(axis=1)<=plays[:,0]))
        self.assertTrue(np.all(t.sum(axis=1)<=a.sum(axis=1)))
        self.assertTrue(np.all(r<=t))
        self.assertTrue(np.all(a[:,1]==0))
        self.assertTrue(np.all(t[:,0]==0))
        self.assertGreater(int(t[:,-1].sum()),0)
        again=allocate(plays,self.evidence())
        for k in result:self.assertTrue(np.array_equal(result[k],again[k]))
    def test_empty_opportunities(self):
        for a in allocate(np.zeros((1000,2),int),self.evidence()).values():
            self.assertTrue(np.all(a==0))
    def test_bad_input(self):
        with self.assertRaises(ValueError):allocate(np.array([[-1,5]]),self.evidence())
        with self.assertRaises(ValueError):allocate(np.array([[1.2,5.0]]),self.evidence())

if __name__=="__main__":unittest.main()
