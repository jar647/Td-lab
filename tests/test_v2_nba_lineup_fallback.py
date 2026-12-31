import unittest
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from nba_lineup_fallback import recover, SCOREBOARD, BOX

class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,31,16,tzinfo=timezone.utc)
        self.day=self.now.date()
        self.tip=(self.now+timedelta(hours=1)).isoformat()
        self.g={"id":"espn-1","home":"Charlotte Hornets","away":"San Antonio Spurs","date":self.tip}
        self.bid="0022600480"
        self.match={"gameId":self.bid,"gameStatus":1,"gameTimeUTC":self.tip,"homeTeam":{"teamTricode":"CHA"},"awayTeam":{"teamTricode":"SAS"}}
        self.box=deepcopy(self.match)
        for key,base in (("homeTeam",100),("awayTeam",200)):
            self.box[key]["players"]=[{"personId":base+i,"name":f"{key} {i}","status":"ACTIVE","starter":"1" if i<5 else "0"} for i in range(8)]
        self.calls=[]
    def loader(self,url):
        self.calls.append(url)
        if url==SCOREBOARD:return {"scoreboard":{"gameDate":str(self.day),"games":[self.match]}}
        if url==BOX.format(self.bid):return {"game":self.box}
        raise AssertionError(url)
    def run_recover(self,old=None,loader=None,now=None,official=None,games=None):
        return recover(games if games is not None else [self.g],official or {},old or {},now or self.now,self.day,loader or self.loader)
    def test_404_alternate_expected_only(self):
        games,source=self.run_recover()
        self.assertEqual(source["status"],"expected")
        self.assertEqual(source["requests"],2)
        self.assertEqual(self.calls,[SCOREBOARD,BOX.format(self.bid)])
        self.assertEqual({t["status"] for t in games["espn-1"]["teams"].values()},{"EXPECTED"})
        self.assertEqual(games["espn-1"]["source_url"],BOX.format(self.bid))
    def test_no_call_when_official_or_far_tipoff(self):
        self.assertFalse(self.run_recover(official={"espn-1":{}})[0])
        self.assertFalse(self.run_recover(games=[dict(self.g,date=(self.now+timedelta(hours=4)).isoformat())])[0])
        self.assertFalse(self.calls)
    def test_wrong_day_no_boxscore(self):
        games,source=self.run_recover(loader=lambda url:{"scoreboard":{"gameDate":"2026-12-30","games":[self.match]}})
        self.assertFalse(games)
        self.assertEqual(source["requests"],1)
    def test_wrong_tipoff_or_started(self):
        self.match["gameTimeUTC"]=(self.now+timedelta(minutes=61)).isoformat()
        self.assertFalse(self.run_recover()[0])
        self.assertEqual(self.calls,[SCOREBOARD])
        self.match["gameTimeUTC"]=self.tip
        self.box["gameStatus"]=2
        self.assertFalse(self.run_recover()[0])
    def test_inactive_or_partial_never_filled(self):
        self.box["homeTeam"]["players"][0]["status"]="INACTIVE"
        self.assertFalse(self.run_recover()[0])
        self.box["homeTeam"]["players"][0]["status"]="ACTIVE"
        self.box["homeTeam"]["players"][1]["starter"]="0"
        self.assertFalse(self.run_recover()[0])
    def test_cache_original_time_retained_and_expires(self):
        games,source=self.run_recover()
        old={"fallback_games":games,"sources":{"lineup_fallback":source}}
        self.calls=[]
        new,s=self.run_recover(old=old,now=self.now+timedelta(minutes=5))
        self.assertEqual(new,games);self.assertEqual(s["requests"],0)
        def fail(*a):raise TimeoutError()
        new,s=self.run_recover(old=old,now=self.now+timedelta(minutes=11),loader=fail)
        self.assertEqual(new,games)
        self.assertEqual(new["espn-1"]["observed_at"],self.now.isoformat())
        new,s=self.run_recover(old=old,now=self.now+timedelta(minutes=16),loader=fail)
        self.assertFalse(new)
    def test_duplicate_fixture_refused(self):
        def loader(url):
            return {"scoreboard":{"gameDate":str(self.day),"games":[self.match,self.match]}}
        self.assertFalse(self.run_recover(loader=loader)[0])
    def test_request_cap(self):
        fixtures=[];board=[]
        for i in range(6):
            tip=(self.now+timedelta(minutes=30+i)).isoformat()
            fixtures.append(dict(self.g,id=str(i),date=tip))
            board.append(dict(self.match,gameId=str(22600480+i).zfill(10),gameTimeUTC=tip))
        def loader(url):
            self.calls.append(url)
            if url==SCOREBOARD:return {"scoreboard":{"gameDate":str(self.day),"games":board}}
            raise TimeoutError()
        games,s=self.run_recover(games=fixtures,loader=loader)
        self.assertEqual(s["requests"],4);self.assertEqual(len(self.calls),4)

if __name__=="__main__":unittest.main()
