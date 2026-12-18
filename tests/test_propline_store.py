import datetime as dt
import unittest
from unittest.mock import Mock
from scripts.propline_store import due, delay_for, run, UTC, board_chunks, chunk_requests, PrivateStore, StoreUnavailable, PROJECT_URL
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
    def test_lease_releases_on_exception(self):
        s=PrivateStore(PROJECT_URL,"fake")
        s._request=Mock(side_effect=[True,True,True])
        with self.assertRaisesRegex(RuntimeError,"test failure"):
            with s.writer_lease(300) as renew:
                renew()
                raise RuntimeError("test failure")
        calls=s._request.call_args_list
        self.assertEqual(calls[0].args[1],calls[1].args[1])
        self.assertEqual(calls[2].args[1]["p_owner"],calls[0].args[1]["p_owner"])
        self.assertEqual(calls[2].args[0],"rpc/prop_shop_release_odds_writer")
    def test_busy_lease_never_releases_another_worker(self):
        s=PrivateStore(PROJECT_URL,"fake")
        s._request=Mock(return_value=False)
        with s.writer_lease(300) as renew:
            self.assertIsNone(renew)
        s._request.assert_called_once()
    def test_vault_provisioning_requires_acknowledgement(self):
        s=PrivateStore(PROJECT_URL,"fake")
        s._request=Mock(return_value=False)
        with self.assertRaises(StoreUnavailable):
            s.provision_vault("fake-provider-key")
    def test_adaptive_polling(self):
        self.assertEqual(delay_for(board(.5,0)["event_starts"],NOW),dt.timedelta(minutes=5))
        self.assertTrue(due(board(4,9),None,NOW))
        self.assertTrue(due(board(.5,10),None,NOW))
        self.assertTrue(due(board(10,9),None,NOW))
        self.assertTrue(due(board(10,65),None,NOW))
        self.assertFalse(due(board(24,4),None,NOW))
        self.assertTrue(due(board(24,5),None,NOW))
        self.assertTrue(due(board(30,55),None,NOW))
        self.assertTrue(due(board(72,5),None,NOW))
        self.assertFalse(due(board(72,4),None,NOW))
        self.assertEqual(delay_for([],NOW),dt.timedelta(minutes=60))
        self.assertEqual(delay_for(board(-1,0)['event_starts'],NOW),dt.timedelta(minutes=60))
    def test_early_nfl_board_refreshes_before_prices_expire(self):
        s=FakeStore({NBA:board(4,1),NFL:board(30,19)}, {NFL:{'status':'ok','next_due_at':(NOW+dt.timedelta(minutes=41)).isoformat()}})
        calls=[]
        def fetch(sport,key,last_quota):
            calls.append(sport)
            return {'sport':sport,'quota':{},'markets':[{'commence_time':(NOW+dt.timedelta(hours=30)).isoformat()}]}
        result=run(s,'secret',clock=lambda:NOW,fetch=fetch)
        self.assertEqual(calls,[NFL])
        self.assertEqual([r['status'] for r in result],['not_due','ok'])
        self.assertEqual(s.records[-1],(NFL,NOW,NOW+dt.timedelta(minutes=5),'ok'))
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
    def test_large_board_is_chunked_and_count_preserved(self):
        data={"sport":NBA,"fetched_at":NOW.isoformat(),"quota":{},
              "markets":[{"provider_event_id":str(i//30),"commence_time":NOW.isoformat(),"description":"x"*500} for i in range(100)]}
        chunks=board_chunks(data,max_bytes=3000)
        self.assertEqual(sum(c["quote_count"] for c in chunks),100)
        groups=list(chunk_requests(chunks,max_bytes=7000))
        self.assertGreater(len(groups),1)
        self.assertEqual(sum(len(g) for g in groups),len(chunks))
    def test_global_cooldown_skips_other_league(self):
        s=FakeStore(states={NFL:{"status":"rate_limited","next_due_at":(NOW+dt.timedelta(minutes=30)).isoformat()}})
        self.assertEqual(run(s,"secret",clock=lambda:NOW,fetch=lambda *a,**k: self.fail("new request")), [{"status":"provider_cooldown"}])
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
