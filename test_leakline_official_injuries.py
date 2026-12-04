import datetime as dt
import unittest
from scripts.leakline_official_injuries import discover, parse_rows, ET

class TestOfficialInjuries(unittest.TestCase):
    def test_discovery(self):
        base="https://ak-static.cms.nba.com/referee/injury/Injury-Report_2026-12-04_"
        page=" ".join(base+x+".pdf" for x in ("04_00PM","05_45PM","06_15PM"))
        now=dt.datetime(2026,12,4,18,0,tzinfo=ET)
        stamp,url=discover(page,now)
        self.assertEqual(stamp.hour,17)
        self.assertTrue(url.endswith("05_45PM.pdf"))
        with self.assertRaises(ValueError):
            discover(page,now+dt.timedelta(hours=6))
    def test_rows(self):
        stamp=dt.datetime(2026,12,4,17,45,tzinfo=ET)
        result=parse_rows([
            ["12/04/2026","07:00 (ET)","PHI@ATL","Philadelphia 76ers","Test, Player","Out","Injury"],
            ["","","","","Another, Player","Questionable","Injury"],
            ["","","","Atlanta Hawks","NOT YET SUBMITTED","",""],
        ],stamp,"fixture")
        self.assertEqual(len(result["rows"]),2)
        self.assertEqual(result["rows"][1]["team"],"Philadelphia 76ers")
        self.assertEqual(result["notSubmitted"][0]["team"],"Atlanta Hawks")
        self.assertFalse(result["completeAvailability"])
        self.assertFalse(result["rows"][0]["confirmedLineup"])
        self.assertEqual(result["issues"],[])

if __name__=="__main__":
    unittest.main()
