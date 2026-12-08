import unittest
import numpy as np
from research_lab.nfl_yardage_bridge import allocate_yards

class YardageTests(unittest.TestCase):
    def fixture(self,n):
        rng=np.random.default_rng(647)
        attempts=rng.multinomial(32,[.8,.1,.1],size=n)
        targets=rng.multinomial(28,[.1,.8,.1],size=n)
        receptions=rng.binomial(targets,.65)
        carries=rng.multinomial(25,[.1,.8,.1],size=n)
        work={"attempts":attempts,"targets":targets,"receptions":receptions,"carries":carries}
        rush=(np.array([-2.,0.,4.5,8.]),np.array([.1,.1,.6,.2]))
        rec=(np.array([-3.,0.,10.,20.]),np.array([.1,.1,.6,.2]))
        evidence={"rush":{"pool":rush,"groups":[(rush,.5)]*3},"receive":{"pool":rec,"groups":[(rec,.5)]*3}}
        return work,evidence

    def test_full_scale(self):
        w,e=self.fixture(100000)
        a=allocate_yards(w,e);b=allocate_yards(w,e)
        for k in a:np.testing.assert_array_equal(a[k],b[k])
        np.testing.assert_array_equal(a["passing_yards"].sum(axis=1),a["receiving_yards"].sum(axis=1))
        np.testing.assert_array_equal(a["completions"].sum(axis=1),w["receptions"].sum(axis=1))
        np.testing.assert_array_equal(a["rush_rec_yards"],a["rushing_yards"]+a["receiving_yards"])
        self.assertTrue((a["completions"]<=w["attempts"]).all())
        self.assertTrue((a["receiving_yards"]<0).any())
        self.assertTrue((a["rushing_yards"]<0).any())
        self.assertTrue((a["passing_yards"][a["completions"]==0]==0).all())

    def test_zero(self):
        w,e=self.fixture(10)
        for x in w.values():x[:]=0
        for x in allocate_yards(w,e).values():self.assertFalse(x.any())

    def test_bad_budget(self):
        w,e=self.fixture(10)
        w["receptions"][0,0]=100
        with self.assertRaises(ValueError):allocate_yards(w,e)

if __name__=="__main__":unittest.main()
