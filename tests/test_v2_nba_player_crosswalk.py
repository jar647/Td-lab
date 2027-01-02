from copy import deepcopy
from datetime import datetime, timezone, timedelta
from decimal import Decimal
import unittest
from scripts.v2_nba_player_crosswalk import build_crosswalk, provider_name_key
from scripts.v2_market_contracts import Contract

NOW=datetime(2027,1,1,15,tzinfo=timezone.utc)
TIP=(NOW+timedelta(hours=7)).isoformat()
class CrosswalkTests(unittest.TestCase):
    def setUp(self):
        at=(NOW-timedelta(hours=1)).isoformat()
        self.feed={"source":"ESPN public NBA scoreboard/summary","generated_at":at,"games":[
            {"id":"999","home":"Home","away":"Away","date":TIP,"status":"STATUS_SCHEDULED","season_type":2}]}
        self.rosters={"source":"ESPN team rosters + ESPN Fantasy","generated_at":at,"teams":{},"players":{}}
        teams={}
        for idx,team in enumerate(("Home","Away")):
            ids=[];starters=[]
            for i in range(5):
                model=str(100+idx*10+i);nba=str(200+idx*10+i);name=f"{team} Player {i}"
                ids.append(model);self.rosters["players"][model]={"name":name,"team":team}
                starters.append({"nba_id":nba,"name":name})
            self.rosters["teams"][team]=ids;teams[team]={"status":"EXPECTED","starters":starters,"roster":[]}
        self.ctx={"generated_at":at,"sources":{"lineups":{"status":"ok","retrieved_at":at,
            "url":"https://stats.nba.com/js/data/leaders/00_daily_lineups_20270101.json"}},
            "games":{"999":{"nba_game_id":"0022600486","tipoff":TIP,"observed_at":at,"teams":teams}}}
    def go(self):
        return build_crosswalk(self.feed,self.rosters,self.ctx,"999",NOW)
    def test_independent_namespace_and_expiry_before_tip(self):
        r,s=self.go()
        self.assertEqual(s["identity_matches"],10)
        self.assertIsNone(r["provider_event_id"])
        self.assertEqual(r["players"][0]["provider_player_id"],"nba:200")
        self.assertEqual(r["players"][0]["model_player_id"],"100")
        self.assertEqual(r["players"][0]["name_key"],"home player 0")
        self.assertLess(datetime.fromisoformat(r["players"][0]["valid_until"]),datetime.fromisoformat(TIP))
    def test_accent_not_stripped_and_ambiguous_name_held(self):
        self.ctx["games"]["999"]["teams"]["Home"]["starters"][0]["name"]="Hóme Player 0"
        self.rosters["players"]["101"]["name"]="Home Player 2"
        r,s=self.go()
        self.assertEqual(s["identity_matches"],7)
        self.assertEqual(s["held"],3)
        self.assertNotIn("nba:200",[p["provider_player_id"] for p in r["players"]])
    def test_cross_team_identity_not_guessed(self):
        self.ctx["games"]["999"]["teams"]["Home"]["starters"][0]["name"]="Away Bench"
        self.rosters["teams"]["Away"].append("333");self.rosters["players"]["333"]={"name":"Away Bench","team":"Away"}
        r,s=self.go();self.assertEqual(s["hold_reasons"],{"TEAM_OR_MODEL_ID_CONFLICT":1})
    def test_duplicate_nba_ids_invalid(self):
        self.ctx["games"]["999"]["teams"]["Away"]["starters"][0]["nba_id"]="200"
        with self.assertRaises(ValueError): self.go()
    def test_duplicate_roster_or_fixture_invalid(self):
        self.rosters["teams"]["Away"].append("100")
        with self.assertRaises(ValueError): self.go()
        self.rosters["teams"]["Away"].pop()
        self.feed["games"].append({**self.feed["games"][0],"id":"998"})
        with self.assertRaises(ValueError): self.go()
    def test_stale_untrusted_or_wrong_fixture_source_held(self):
        for patch in ({"url":"https://other.example/lineup"},{"url":"https://stats.nba.com/js/data/leaders/00_daily_lineups_20261231.json"},
                      {"retrieved_at":(NOW-timedelta(hours=7)).isoformat()},{"retrieved_at":(NOW+timedelta(seconds=1)).isoformat()}):
            original=deepcopy(self.ctx);self.ctx["sources"]["lineups"].update(patch)
            with self.assertRaises(ValueError):self.go()
            self.ctx=original
        self.ctx["games"]["999"]["tipoff"]=(NOW+timedelta(hours=8)).isoformat()
        with self.assertRaises(ValueError):self.go()
    def fallback(self):
        at=(NOW-timedelta(minutes=2)).isoformat()
        tip=(NOW+timedelta(hours=2)).isoformat()
        self.feed["games"][0]["date"]=tip
        game=self.ctx["games"].pop("999")
        game.update(tipoff=tip,observed_at=at,source="NBA_CDN_PREGAME_EXPECTED",
                    source_url="https://cdn.nba.com/static/json/liveData/boxscore/boxscore_0022600486.json")
        for team in game["teams"].values():
            for p in team["starters"]:p.update(status="Expected",availability="Active")
        self.ctx.update(generated_at=at,fallback_games={"999":game})
        self.ctx["sources"]["lineups"]["status"]="unavailable"
        self.ctx["sources"]["lineup_fallback"]={"status":"expected","url":"https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json"}
        return game
    def test_fresh_cdn_expected_identity_not_confirmation(self):
        self.fallback()
        r,s=self.go()
        self.assertEqual(s["identity_matches"],10)
        self.assertEqual(r["players"][0]["provider_player_id"],"nba:200")
        self.assertIn("expected starters",r["players"][0]["source"])
        self.assertEqual(datetime.fromisoformat(r["players"][0]["valid_until"]),NOW+timedelta(minutes=13))
        self.assertIsNone(r["provider_event_id"])
    def test_cdn_stale_future_wrong_source_or_fixture_held(self):
        self.fallback();original=deepcopy(self.ctx)
        for patch in ({"observed_at":(NOW-timedelta(minutes=16)).isoformat()},
                      {"observed_at":(NOW+timedelta(seconds=1)).isoformat()},
                      {"source_url":"https://cdn.nba.com/static/json/liveData/boxscore/boxscore_0022600487.json"},
                      {"source":"NBA_CDN_CONFIRMED"},{"tipoff":TIP}):
            self.ctx=deepcopy(original);self.ctx["fallback_games"]["999"].update(patch)
            with self.assertRaises(ValueError):self.go()
        self.ctx=deepcopy(original);self.ctx["sources"]["lineup_fallback"]["url"]="https://other.example/scoreboard"
        with self.assertRaises(ValueError):self.go()
    def test_cdn_never_overrides_official_or_ambiguous_identity(self):
        game=self.fallback();original=deepcopy(self.ctx)
        for key in ("999","998"):
            self.ctx=deepcopy(original);self.ctx["games"][key]=deepcopy(game)
            with self.assertRaises(ValueError):self.go()
        self.ctx=deepcopy(original);self.ctx["fallback_games"]["998"]=deepcopy(game)
        with self.assertRaises(ValueError):self.go()
    def test_cdn_requires_active_expected_starters_and_nearby_tip(self):
        game=self.fallback();original=deepcopy(self.ctx)
        for patch in ({"status":"CONFIRMED"},{"roster":[{"nba_id":"200"}]}):
            self.ctx=deepcopy(original);self.ctx["fallback_games"]["999"]["teams"]["Home"].update(patch)
            with self.assertRaises(ValueError):self.go()
        self.ctx=deepcopy(original);self.ctx["fallback_games"]["999"]["teams"]["Home"]["starters"][0]["availability"]="Inactive"
        with self.assertRaises(ValueError):self.go()
        self.ctx=deepcopy(original);self.feed["games"][0]["date"]=TIP;self.ctx["fallback_games"]["999"]["tipoff"]=TIP
        with self.assertRaises(ValueError):self.go()
    def test_provider_requires_explicit_id_name_and_both_sides(self):
        c=Contract("NBA","991","player_points","nba:200",Decimal("15"),"full","test","over")
        o=[{"name":"Over","point":15,"description":"Home Player 0","player_id":"nba:200"},
           {"name":"Under","point":15.0,"description":"Home Player 0","player_id":"nba:200"}]
        event={"sport_key":"basketball_nba","id":"991","bookmakers":[{"key":"hardrock","markets":[{"key":"player_points","outcomes":o}]}]}
        self.assertEqual(provider_name_key(event,c),"home player 0")
        for patch in ({"description":"Wrong"},{"player_id":"nba:201"},{"name":"Over"},{"point":15.5}):
            old=o[1].copy();o[1].update(patch);self.assertIsNone(provider_name_key(event,c));o[1]=old
        o.append({"name":"Over","point":16,"description":"Home Player 0","player_id":"nba:201"})
        self.assertIsNone(provider_name_key(event,c))

