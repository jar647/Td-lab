import datetime as dt
import unittest
from scripts.propline_store import due, delay_for, run, UTC
from scripts.propline_provider import ProviderUnavailable

NOW = dt.datetime(2026,12,17,15,tzinfo=UTC)
NBA = "basketball_nba"
NFL = "football_nfl"

class FakeStore:
    def __init__(self, boards=None, states=None):
        self.boards, self.states = boards or {}, states or {}
        self.published, self.records = [], []
    def metadata(self): return self.boards, self.states
    def publish(self, batch):
        self.published.append(batch)
        return len(batch["markets"])
    def record(self, *args): self.records.append(args)

def board(hours, age):
    return {"event_starts":[(NOW+dt.timedelta(hours=hours)).isoformat()],
            "fetched_at":(NOW-dt.timedelta(minutes=age)).isoformat(), "quota":{}}

class Tests(unittest.TestCase):
    def test_adaptive_polling(self):
        self.assertEqual(delay_for(board(.5,0)["event_starts"],NOW),dt.timedelta(minutes=5))
        self.assertFalse(due(board(4,10),None,NOW))
        self.assertTrue(due(board(.5,10),None,NOW))
        self.assertFalse(due(board(10,40),None,NOW))
        self.assertTrue(due(board(10,65),None,NOW))
        self.assertFalse(due(board(30,65),None,NOW))
    def test_failed_attempt_backoff_overrides_old_data(self):
        self.assertFalse(due(board(.5,65),{"status":"unavailable","next_due_at":(NOW+dt.timedelta(minutes=15)).isoformat()},NOW))
    def test_no_repeated_calls_when_not_due(self):
        s=FakeStore({NBA:board(4,1),NFL:board(4,1)})
        def fetch(*args,**kw): raise AssertionError("unexpected request")
        result=run(s,"secret",clock=lambda:NOW,fetch=fetch)
        self.assertEqual([r["status"] for r in result],["not_due","not_due"])
        self.assertEqual(s.published,[])
    def test_rate_limit_stops_both_without_publishing(self):
        s=FakeStore(); calls=[]
        def fetch(sport,*args,**kw):
            calls.append(sport)
            raise ProviderUnavailable("Provider HTTP 429")
        self.assertEqual(run(s,"secret",clock=lambda:NOW,fetch=fetch),[{"sport":NBA,"status":"rate_limited"}])
        self.assertEqual(calls,[NBA]); self.assertEqual(s.published,[])
    def test_fetch_then_atomic_publish_passes_quota(self):
        s=FakeStore(); quota={"limit":5000,"remaining":4900,"reset":int(NOW.timestamp())+600}
        seen=[]
        def fetch(sport,key,last_quota):
            seen.append(last_quota)
            return {"sport":sport,"quota":quota,"markets":[{"commence_time":(NOW+dt.timedelta(hours=1)).isoformat()}]}
        results=run(s,"secret",clock=lambda:NOW,fetch=fetch)
        self.assertEqual([r["status"] for r in results],["ok","ok"])
        self.assertEqual(seen,[{},quota]); self.assertEqual(len(s.published),2)

if __name__=="__main__":unittest.main()
