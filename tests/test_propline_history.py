import datetime as dt
import unittest
import urllib.error
from scripts.propline_history import HistoryAPI, collect, closing_rows, grade_rows, choose_events
from scripts.propline_provider import ProviderUnavailable
from scripts.propline_store import UTC

NOW=dt.datetime(2026,12,17,15,tzinfo=UTC)
SPORT="basketball_nba"
KICK=NOW-dt.timedelta(days=1)
def payload(outcome):
    return {"status":"final","bookmakers":[{"key":"hardrock","markets":[{"key":"player_points","line_type":"main","outcomes":[outcome]}]}]}
def closing_payload():
    return payload({"price":-115,"point":23.5,"name":"Over","description":"Test Player",
                   "closing_at":(KICK-dt.timedelta(minutes=1)).isoformat(),
                   "closing_last_seen_at":(KICK-dt.timedelta(minutes=1)).isoformat()})
def results_payload():
    return payload({"resolution":"won","actual_value":26,"point":23.5,"name":"Over","description":"Test Player",
                   "resolved_at":(KICK+dt.timedelta(hours=3)).isoformat()})
class Response:
    def __init__(self,data):
        self.headers={"Content-Type":"application/json"};self.data=data
    def __enter__(self):return self
    def __exit__(self,*args):return False
    def read(self,limit):return self.data
class Tests(unittest.TestCase):
    def test_closing_before_kickoff_and_no_hindsight_open(self):
        q={"price":-115,"point":23.5,"name":"Over","description":"Test Player",
           "closing_at":(KICK-dt.timedelta(minutes=1)).isoformat(),
           "opening_at":(KICK-dt.timedelta(days=1)).isoformat(),"opening_price":-110}
        self.assertEqual(closing_rows(SPORT,payload(q),KICK)[0]["opening_price"],-110)
        q["opening_at"]=(KICK+dt.timedelta(seconds=1)).isoformat()
        self.assertIsNone(closing_rows(SPORT,payload(q),KICK)[0]["opening_price"])
        q["closing_at"]=(KICK+dt.timedelta(seconds=1)).isoformat()
        self.assertEqual(closing_rows(SPORT,payload(q),KICK),[])
    def test_grade_requires_final_and_postkickoff_timestamp(self):
        q={"resolution":"won","actual_value":26,"resolved_at":(KICK+dt.timedelta(hours=3)).isoformat()}
        self.assertEqual(grade_rows(SPORT,payload(q),KICK)[0]["actual"],26)
        data=payload(q);data["status"]="in_progress"
        self.assertFalse(grade_rows(SPORT,data,KICK))
        q["resolved_at"]=(KICK-dt.timedelta(days=1)).isoformat()
        self.assertFalse(grade_rows(SPORT,payload(q),KICK))
    def test_archive_exact_provider_identity_only_when_verified(self):
        q={"player_id":"nba:123","resolution":"won","actual_value":26,"point":23.5,"name":"Over","description":"Test Player","resolved_at":(KICK+dt.timedelta(hours=3)).isoformat()}
        data=dict(payload(q),id="1",sport_key=SPORT)
        r=grade_rows(SPORT,data,KICK,expected_event="1")[0]
        self.assertEqual(r["provider_player_id"],"nba:123")
        self.assertEqual(r["identity_source"],"provider_event_player_v1")
        for bad in (dict(data,id="2"),dict(data,sport_key="football_nfl"),dict(data,commence_time=NOW.isoformat()),payload(q)):
            self.assertNotIn("provider_player_id",grade_rows(SPORT,bad,KICK,expected_event="1")[0])
        data["bookmakers"][0]["markets"][0]["outcomes"].append(dict(q,player_id=None))
        self.assertTrue(all("provider_player_id" not in r for r in grade_rows(SPORT,data,KICK,expected_event="1")))
    def test_choose_recent_and_expiring_unseen_games(self):
        events=[{"id":str(i),"commence_time":(NOW-dt.timedelta(days=i)).isoformat(),"status":"final"} for i in [1,2,5,29,31]]
        self.assertEqual([e["id"] for e in choose_events(events,{"1"},NOW,2)],["29","2"])
    def test_history_api_retries_transient_errors_with_backoff_and_cap(self):
        attempts=[];delays=[]
        def opener(req,timeout):
            attempts.append(req.full_url)
            if len(attempts)<3:
                raise urllib.error.HTTPError(req.full_url,504,"Gateway Timeout",{},None)
            return Response(b'{"ok": true}')
        api=HistoryAPI("secret",5,opener=opener,retries=2,backoff=(1,2),sleep=delays.append)
        self.assertEqual(api.get("/sports/basketball_nba/scores",days_from=30),{"ok":True})
        self.assertEqual((api.calls,len(attempts),delays),(3,3,[1,2]))
    def test_history_api_does_not_retry_client_errors(self):
        attempts=[]
        def opener(req,timeout):
            attempts.append(req.full_url)
            raise urllib.error.HTTPError(req.full_url,400,"Bad Request",{},None)
        api=HistoryAPI("secret",5,opener=opener,retries=2,sleep=lambda _:None)
        with self.assertRaises(ProviderUnavailable) as error:
            api.get("/sports/basketball_nba/scores",days_from=30)
        self.assertEqual(str(error.exception),"History provider HTTP 400")
        self.assertEqual(api.calls,1)
    def test_history_api_call_cap_blocks_retry_after_budget(self):
        attempts=[]
        def opener(req,timeout):
            attempts.append(req.full_url)
            raise urllib.error.HTTPError(req.full_url,504,"Gateway Timeout",{},None)
        api=HistoryAPI("secret",2,opener=opener,retries=3,sleep=lambda _:None)
        with self.assertRaises(ProviderUnavailable) as error:
            api.get("/sports/basketball_nba/scores",days_from=30)
        self.assertIn("budget",str(error.exception))
        self.assertEqual((api.calls,len(attempts)),(2,2))
    def test_collect_saves_grades_with_empty_closing_when_closing_missing(self):
        kick=NOW-dt.timedelta(days=1)
        scores=[{"id":"1","commence_time":kick.isoformat(),"status":"final","home_team":"Home","away_team":"Away"}]
        class Store:
            def __init__(self):self.writes=[]
            def _request(self,path,data=None,upsert=False):
                if data is not None:self.writes.append(data);return None
                return []
        class API:
            def get(self,path,**params):
                if path.endswith("/scores"):return scores if "basketball_nba" in path else []
                if path.endswith("/odds/closing"):
                    # Payload has no valid closing timestamp, so closing_rows is empty.
                    return payload({"price":-115,"point":23.5,"name":"Over","description":"Test Player"})
                return results_payload()
        store=Store();report=collect(store,API(),per_sport=1,now=NOW)
        self.assertEqual(report[0]["events_saved"],1)
        self.assertEqual(report[0]["events_skipped"],0)
        self.assertEqual(report[0]["closing_quotes"],0)
        self.assertEqual(report[0]["graded_outcomes"],1)
        self.assertEqual(len(store.writes),1)
        self.assertEqual(store.writes[0]["closing"],[])
        self.assertEqual(store.writes[0]["closing_quote_count"],0)
        self.assertEqual(len(store.writes[0]["grades"]),1)
    def test_collect_isolates_event_and_sport_failures(self):
        kick=NOW-dt.timedelta(days=1)
        def scores(n):
            return [{"id":str(i),"commence_time":kick.isoformat(),"status":"final",
                     "home_team":"Home","away_team":"Away"} for i in range(1,n+1)]
        class Store:
            def __init__(self):self.writes=[]
            def _request(self,path,data=None,upsert=False):
                if data is not None:self.writes.append(data);return None
                return []
        class API:
            def get(self,path,**params):
                if path.endswith("/scores"):
                    if "football_nfl" in path:raise ProviderUnavailable("History provider HTTP 504")
                    return scores(2)
                if "/events/1/odds/closing" in path:raise ProviderUnavailable("History provider HTTP 504")
                if "/events/1/results" in path:return results_payload()
                if "/events/2/odds/closing" in path:return closing_payload()
                if "/events/2/results" in path:raise ProviderUnavailable("History provider unavailable")
                raise AssertionError(path)
        store=Store();report=collect(store,API(),per_sport=2,now=NOW)
        nba=report[0];nfl=report[1]
        self.assertEqual(nba["events_saved"],1)
        self.assertEqual(nba["events_failed"],2)
        self.assertEqual(nba["events_skipped"],1)
        self.assertEqual(nba["errors"],{"History provider HTTP 504":1,"History provider unavailable":1})
        self.assertEqual(len(store.writes),1)
        self.assertEqual(store.writes[0]["provider_event_id"],"1")
        self.assertEqual(store.writes[0]["closing"],[])
        self.assertIn("sport_error",nfl)
        self.assertEqual(nfl["sport_error"],"History provider HTTP 504")

class PriorityTests(unittest.TestCase):
    def fixture(self,i,home="Los Angeles Rams",away="Dallas Cowboys",days=None):
        return {"id":str(i),"commence_time":(NOW-dt.timedelta(days=days if days is not None else i)).isoformat(),"status":"final","home_team":home,"away_team":away}
    def model(self,kind="game",**kw):
        r={"sport":"NFL","mode":"matchup-lineup","draws":100000,"forecast":{"basis":"simulated-score-v1"},
           "home_team":"LA","away_team":"DAL","starts_at":(NOW-dt.timedelta(days=4)).isoformat(),
           "captured_at":(NOW-dt.timedelta(days=5)).isoformat()}
        r.update(kw);return r
    def prop(self,**kw):
        r={"sport":"NFL","gameId":"2026_14_DAL_LA","playerId":"1","player":"Test Player",
           "market":"rec_yds","side":"over","line":40.5,"probability":.6,
           "modelVersion":"v1","eligible":True,"reviewRequired":False,"score":85,
           "startsAt":(NOW-dt.timedelta(days=4)).isoformat(),"capturedAt":(NOW-dt.timedelta(days=5)).isoformat()}
        r.update(kw);return r
    def test_targets_require_immutable_qualified_forecasts_and_union(self):
        from scripts.propline_history import build_targets
        target=build_targets({"records":[self.model(),self.model(draws=1000),self.model(captured_at=NOW.isoformat())]},[self.prop(),self.prop(score=20,gameId="2026_14_DAL_LAC")],{})
        self.assertEqual(len(target),1)
        self.assertEqual(next(iter(target.values())),{"game","prop"})
        self.assertEqual(build_targets({"records":[self.model(captured_at=NOW.isoformat())]},[self.prop(eligible=False)],{}),{})
    def test_priority_dual_match_then_preserves_expiring(self):
        from scripts.propline_history import build_targets
        rows=[self.fixture(i) for i in [1,2,4,5,29]]
        target=build_targets({"records":[self.model(),self.model(starts_at=(NOW-dt.timedelta(days=2)).isoformat())]},[self.prop()],{})
        self.assertEqual([r["id"] for r in choose_events(rows,set(),NOW,3,target,"football_nfl")],["29","4","2"])
    def test_ambiguous_fixture_or_known_event_does_not_boost(self):
        from scripts.propline_history import build_targets
        rows=[self.fixture(4),self.fixture(6,days=4),self.fixture(1),self.fixture(29)]
        target=build_targets({"records":[self.model()]},[],{})
        self.assertEqual([r["id"] for r in choose_events(rows,{"6"},NOW,2,target,"football_nfl")],["29","1"])
        rows=[self.fixture(4,home="Los Angeles Chargers"),self.fixture(1),self.fixture(29)]
        self.assertEqual([r["id"] for r in choose_events(rows,set(),NOW,2,target,"football_nfl")],["29","1"])
    def test_known_and_non_final_never_consume_target_slot(self):
        from scripts.propline_history import build_targets
        target=build_targets({"records":[self.model()]},[self.prop()],{})
        bad=self.fixture(4);bad["status"]="in_progress"
        rows=[bad,self.fixture(1),self.fixture(29)]
        self.assertEqual([r["id"] for r in choose_events(rows,{"1"},NOW,6,target,"football_nfl")],["29"])

    def test_frozen_forward_entry_event_is_prioritized_without_fixture(self):
        rows=[self.fixture(1),self.fixture(4),self.fixture(29)]
        self.assertEqual([r["id"] for r in choose_events(rows,set(),NOW,2,{},"football_nfl")],["29","1"])
        self.assertEqual([r["id"] for r in choose_events(rows,set(),NOW,2,{},"football_nfl",{"4"})],["29","4"])

    def test_read_forward_ids_maps_table_sports_and_paginates(self):
        from scripts.propline_history import read_forward_ids
        class Store:
            def __init__(self):self.paths=[]
            def _request(self,path):
                self.paths.append(path)
                if "offset=0" in path:
                    return [{"sport":"NBA","provider_event_id":"11"},{"sport":"NFL","provider_event_id":"22"},{"sport":"UFC","provider_event_id":"33"}]
                return []
        store=Store();out=read_forward_ids(store)
        self.assertEqual(out,{"basketball_nba":{"11"},"football_nfl":{"22"}})
        self.assertIn("limit=500",store.paths[0])

if __name__=="__main__":unittest.main()
