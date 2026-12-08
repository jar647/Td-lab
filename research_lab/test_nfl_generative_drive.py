"""Synthetic scoring fixtures: fail closed on invalid drive or score accounting."""
import unittest
import numpy as np
import pandas as pd
from research_lab.nfl_drive_outcome_archive import reconstruct, regulation, drive_templates, OUTCOMES
from research_lab.nfl_generative_drive_replay import simulate, team_rates, tilt, overtime
from research_lab.nfl_joint_score_replay import scores

class DriveTests(unittest.TestCase):
    def fixture(self):
        rows=[]
        def play(team,drive,kind,**fields):
            rows.append(dict(play_id=len(rows)+1,posteam=team,defteam="A" if team=="H" else "H",fixed_drive=drive,play_type=kind,touchdown=0,td_team=None,field_goal_result=None,extra_point_result=None,two_point_conv_result=None,safety=0,defensive_two_point_conv=0)|fields)
        play("H",1,"run",touchdown=1,td_team="H")
        play("H",1,"extra_point",extra_point_result="good")
        play("A",2,"pass")
        play("A",2,"field_goal",field_goal_result="made")
        play("H",3,"pass")
        play("A",4,"pass",touchdown=1,td_team="H")
        play("H",4,"extra_point",extra_point_result="good")
        play("H",5,"run")
        play("A",6,"pass")
        play("A",6,"no_play",touchdown=1,td_team="A")
        return pd.DataFrame(rows)
    def test_drive_ledger(self):
        result=reconstruct(self.fixture(),"H","A",{"H":14,"A":3})
        self.assertEqual(result["H"]["n7"],1)
        self.assertEqual(result["H"]["n0"],2)
        self.assertEqual(result["H"]["nonoffensive_points"],7)
        self.assertEqual(result["A"]["n3"],1)
        self.assertEqual(result["A"]["n0"],2)
        for t in ("H","A"):
            self.assertEqual(sum(result[t]["n"+str(v)] for v in OUTCOMES),result[t]["drives"])
    def test_invalid_score_rejected(self):
        with self.assertRaises(ValueError):
            reconstruct(self.fixture(),"H","A",{"H":13,"A":3})
    def test_missing_touchdown_rejected(self):
        f=self.fixture()
        f.loc[0,"touchdown"]=0
        with self.assertRaises(ValueError):
            reconstruct(f,"H","A",{"H":14,"A":3})
    def test_safety_reconciliation(self):
        f=self.fixture()
        f.loc[8,"safety"]=1
        result=reconstruct(f,"H","A",{"H":16,"A":3})
        self.assertEqual(result["H"]["nonoffensive_points"],9)
    def test_shared_score_trials(self):
        # Deterministic fixture: every drive scores a field goal.
        p=pd.DataFrame([{"team":t,"opp":o,"drives":d,"w":1.0,"n0":0,"n3":d,"n6":0,"n7":0,"n8":0} for t,o,d in [("H","A",10),("A","H",10)]])
        paired=pd.DataFrame({"w":[1.0],"home_drives":[10],"away_drives":[10],"home_non":[7],"away_non":[0]})
        result=simulate(p,paired,"H","A",1000,647)
        self.assertTrue(np.all(result==[37,30]))
        self.assertTrue(np.array_equal(result,simulate(p,paired,"H","A",1000,647)))
        self.assertTrue(np.all(result.sum(axis=1)==67))
        self.assertTrue(np.all(result[:,0]-result[:,1]==7))
    def test_drive_template_reconciliation(self):
        f=self.fixture().assign(qtr=4,game_seconds_remaining=600,posteam_score=7,defteam_score=14)
        summary,ledger=reconstruct(f,"H","A",{"H":14,"A":3},return_drives=True)
        rows=drive_templates(f,ledger)
        self.assertEqual(len(rows),6)
        self.assertEqual(sum(r["points"] for r in rows),10)
        self.assertEqual(sum(r["scrimmage_plays"] for r in rows),6)
        self.assertTrue(all(r["start_margin"]==-7 and r["seconds_remaining"]==600 for r in rows))
        f.loc[0,"game_seconds_remaining"]=np.nan
        with self.assertRaisesRegex(ValueError,"pre-drive score state"):
            drive_templates(f,ledger)

    def test_score_grading_accepts_integer_valued_floats(self):
        draws=np.array([[21,17],[14,14],[10,20]])
        a=scores(draws,np.array([21.,17.]),None,np.random.default_rng(647))
        b=scores(draws,np.array([21,17]),None,np.random.default_rng(647))
        self.assertEqual(a,b)
        for actual in ([21.5,17],[-1,17],[np.nan,17],[21]):
            with self.assertRaisesRegex(ValueError,"Invalid observed final score"):
                scores(draws,np.asarray(actual),None,np.random.default_rng(647))

    def test_regulation_boundary(self):
        frame=self.fixture().assign(qtr=4,total_home_score=14,total_away_score=3)
        self.assertEqual(regulation(frame,"H","A",{"H":14,"A":3}),reconstruct(frame,"H","A",{"H":14,"A":3}))
        frame.loc[8,"qtr"]=5
        with self.assertRaisesRegex(ValueError,"Invalid regulation"):
            regulation(frame,"H","A",{"H":14,"A":3})

    def test_overtime_opening_touchdown_rule(self):
        old=np.full((100000,2),20);modern=old.copy()
        touchdowns=np.array([0.,0.,0.,1.,0.])
        overtime(old,[touchdowns,touchdowns],2024,np.random.default_rng(647))
        overtime(modern,[touchdowns,touchdowns],2025,np.random.default_rng(647))
        self.assertTrue(np.all(np.sort(old,axis=1)==[20,26]))
        self.assertTrue(np.all(np.sort(modern,axis=1)==[27,33]))
        self.assertEqual(scores(modern,np.array([27,33]),None,np.random.default_rng(647))["tie_probability"],0.)

    def test_overtime_field_goal_response(self):
        final=np.array([[20,20],[24,17]])
        field_goal=np.array([0.,1.,0.,0.,0.])
        overtime(final,[field_goal,field_goal],2024,np.random.default_rng(647))
        np.testing.assert_array_equal(final,[[26,23],[24,17]])

    def test_probability_tilt(self):
        p=np.array([.6,.2,.05,.1,.05])
        a=tilt(p,3.5)
        self.assertAlmostEqual(float(a.sum()),1.)
        self.assertAlmostEqual(float(a@np.array(OUTCOMES)),3.5,places=6)
        self.assertTrue((a>=0).all())
        self.assertTrue(np.allclose(tilt(p,float(p@np.array(OUTCOMES))),p))
        q=np.array([.5,.5,0.,0.,0.])
        self.assertTrue(np.all(tilt(q,2.)[2:]==0))
    def test_invalid_count_rejected(self):
        with self.assertRaises(ValueError):
            simulate(None,None,"H","A",999,647)

if __name__=="__main__":unittest.main()
