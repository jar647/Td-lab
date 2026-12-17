import unittest
import datetime as dt
from tests.test_propline_forward_entries import eligible,event,quote,BOARD,NOW,START
from scripts.propline_forward_entries import make_entry
from scripts.propline_forward_grades import grade_entry,report
END=START+dt.timedelta(hours=3)
def fixture(grade="won"):
    return {**event(),"grades":[{"market":"player_reception_yds","player":"Player One Jr","side":"Over","line":49.5,"line_type":"alternate","grade":grade,"resolved_at":END.isoformat()}]}
class GradeTests(unittest.TestCase):
    def test_first_quote_grade_and_real_entry_price_metrics(self):
        row=eligible();row["outcome"]={"status":"win"}
        entry=make_entry(row,event(),[quote()],BOARD,NOW)[0]
        receipt,reason=grade_entry(entry,row,fixture(),END+dt.timedelta(minutes=1))
        self.assertEqual(reason,"verified")
        x=report([entry],[receipt])["groups"][0]
        self.assertEqual(x["graded"],1)
        self.assertAlmostEqual(x["matched_baseline"]["entry_price_roi"],100/115,places=4)
        self.assertEqual(x["calibration_holdout"]["promote"],False)
    def test_no_grade_if_disagreement_or_after_now(self):
        row=eligible();row["outcome"]={"status":"loss"}
        entry=make_entry(row,event(),[quote()],BOARD,NOW)[0]
        self.assertEqual(grade_entry(entry,row,fixture(),END+dt.timedelta(minutes=1))[1],"grade_disagreement_or_void")
        self.assertIsNone(grade_entry(entry,row,fixture(),START+dt.timedelta(minutes=1))[0])
        self.assertIsNone(grade_entry(entry,None,fixture(),END+dt.timedelta(minutes=1))[0])
        self.assertIsNone(grade_entry(entry,row,fixture("void"),END+dt.timedelta(minutes=1))[0])
    def test_ungraded_not_counted_as_loss(self):
        e=make_entry(eligible(),event(),[quote()],BOARD,NOW)[0]
        g=report([e],[])["groups"][0]
        self.assertEqual(g["captured"],1);self.assertEqual(g["graded"],0)
        self.assertIsNone(g["matched_baseline"]["entry_price_roi"])
if __name__=="__main__":unittest.main()
