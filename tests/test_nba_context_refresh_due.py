import datetime as dt
import unittest
from scripts.nba_context_refresh_due import refresh_scope

class ContextRefreshDue(unittest.TestCase):
    def test_scope(self):
        now=dt.datetime(2026,12,9,13,40,tzinfo=dt.timezone.utc)
        def game(hours,status='STATUS_SCHEDULED'):
            return {'date':(now+dt.timedelta(hours=hours)).isoformat(),'status':status}
        def injury(hours,status='ok'):
            return {'generated_at':(now-dt.timedelta(hours=hours)).isoformat(),'status':status}
        self.assertEqual(refresh_scope([game(35)],injury(12.5),now),'injuries')
        self.assertEqual(refresh_scope([game(35)],injury(5.9),now),'none')
        self.assertEqual(refresh_scope([game(35)],injury(6),now),'injuries')
        self.assertEqual(refresh_scope([game(35)],injury(-1),now),'injuries')
        self.assertEqual(refresh_scope([game(35)],injury(1,'error'),now),'injuries')
        self.assertEqual(refresh_scope([game(35)],{},now),'injuries')
        self.assertEqual(refresh_scope([game(23)],injury(0),now),'full')
        self.assertEqual(refresh_scope([game(35),game(1)],injury(0),now),'full')
        self.assertEqual(refresh_scope([game(48)],injury(13),now),'none')
        self.assertEqual(refresh_scope([game(35,'STATUS_FINAL')],injury(13),now),'none')
        self.assertEqual(refresh_scope([],injury(13),now),'none')

if __name__=='__main__':unittest.main()
