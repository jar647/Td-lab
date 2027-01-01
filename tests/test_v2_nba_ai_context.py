import unittest
from copy import deepcopy
from datetime import datetime,timezone,timedelta
from dataclasses import replace
from scripts.nba_crossbook_capture import normalize
from scripts.v2_nba_pair_adapter import normalize_pairs
from scripts.v2_game_pairs import normalize as normalize_game_pairs
from scripts.v2_nba_ai_context import build_evidence,review_capture
from scripts.v2_ai_budget import Budget

class NBAContextTests(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2026,12,31,18,tzinfo=timezone.utc)
        self.tip=(self.now+timedelta(hours=2)).isoformat()
        self.time=(self.now-timedelta(minutes=2)).isoformat()
        self.captured=self.now-timedelta(seconds=30)
        self.settle="test_full_game"
        self.board=[{"sport_key":"basketball_nba","id":"991","home_team":"Home","away_team":"Away",
            "commence_time":self.tip,"bookmakers":[{"key":"hardrock","markets":[
            {"key":"player_points","last_update":self.time,"line_type":"main","outcomes":[
                {"player_id":"nba:123","description":"Test Player","name":side,"point":20.5,"price":-110,
                 "last_seen_at":self.time} for side in ("Over","Under")]}]}]}]
        rows,_=normalize(self.board,self.captured,"context-only")
        self.quote=normalize_pairs(rows,self.now,self.settle)[0]
        def team(prefix,base):
            return [{"name":f"{prefix} {i}","nba_id":str(base+i),"availability":"Active"} for i in range(5)]
        home=team("Home",200); home[0]["name"]="Test Player"
        away=team("Away",300)
        self.context={"generated_at":self.time,"sources":{"lineups":{"status":"ok","retrieved_at":self.time,"url":"https://stats.nba.com/js/data/leaders/00_daily_lineups_20261231.json"}},
            "games":{"espn-game":{"tipoff":self.tip,"observed_at":self.time,"teams":{
                "Home":{"status":"CONFIRMED","starters":home,"roster":[]},
                "Away":{"status":"CONFIRMED","starters":away,"roster":[]}}}},
            "availability":{"generated_at":self.time,"source":"ESPN","status":"ok","injuries":[]}}
        self.rosters={"generated_at":self.time,"source":"ESPN team rosters + classifications",
           "teams":{"Home":[],"Away":[]},"players":{}}
        for t,players in [("Home",home),("Away",away)]:
            for p in players:
                # Explicitly different ID namespaces.
                pid=str(int(p["nba_id"])+1000)
                self.rosters["teams"][t].append(pid)
                self.rosters["players"][pid]={"name":p["name"],"team":t}
        self.slate={"status":"RESEARCH_ONLY","plays":[],"research_candidates":[
            {"contract":self.quote.contract,"target_quote":self.quote,"decision":{"status":"PASS"}}]}
    def evidence(self):
        return build_evidence(self.quote,self.board,self.captured,self.context,self.rosters,self.now,verified_settlement=self.settle)
    def test_verified_namespaced_identity_no_minutes_assumption(self):
        e=self.evidence()
        self.assertEqual(e.contract,self.quote.contract)
        self.assertEqual((e.injury,e.role,e.lineup,e.context),("CONFIRMED","UNCERTAIN","CONFIRMED","UNKNOWN"))
    def test_expected_not_confirmed(self):
        self.context["games"]["espn-game"]["teams"]["Home"]["status"]="EXPECTED"
        e=self.evidence()
        self.assertEqual((e.injury,e.role,e.lineup),("UNKNOWN","UNCERTAIN","UNCERTAIN"))
    def test_injury_conflict(self):
        self.context["availability"]["injuries"]=[{"player_id":"1200","player":"Test Player","team":"Home","status":"Out"}]
        e=self.evidence()
        self.assertEqual((e.injury,e.role),("UNCERTAIN","UNCERTAIN"))
    def test_stale_or_future_sources(self):
        for value in (self.now-timedelta(minutes=16),self.now+timedelta(seconds=1)):
            self.context["availability"]["generated_at"]=value.isoformat()
            with self.assertRaises(ValueError): self.evidence()
    def test_duplicate_name_in_game_roster(self):
        self.rosters["players"]["1300"]["name"]="Test Player"
        with self.assertRaises(ValueError): self.evidence()
    def test_wrong_event_or_price(self):
        q=self.quote
        for self.quote in (replace(q,price=-112),replace(q,contract=replace(q.contract,event="other"))):
            with self.assertRaises(ValueError): self.evidence()
    def test_conflicting_provider_name(self):
        self.board[0]["bookmakers"][0]["markets"][0]["outcomes"][1]["description"]="Wrong Player"
        with self.assertRaises(ValueError): self.evidence()
    def test_untrusted_lineup_source(self):
        self.context["sources"]["lineups"]["url"]="https://example.com/js/data/leaders/00_daily_lineups_20261231.json"
        with self.assertRaises(ValueError): self.evidence()
    def test_duplicate_provider_event_id(self):
        event=deepcopy(self.board[0]);event["commence_time"]=(self.now+timedelta(hours=3)).isoformat()
        self.board.append(event)
        with self.assertRaises(ValueError): self.evidence()
    def test_ambiguous_game(self):
        self.context["games"]["another"]=deepcopy(self.context["games"]["espn-game"])
        with self.assertRaises(ValueError): self.evidence()
    def test_conflicting_injury_id(self):
        self.context["availability"]["injuries"]=[{"player_id":"999","player":"Test Player","team":"Home","status":"Out"}]
        with self.assertRaises(ValueError): self.evidence()
    def test_expected_cdn_fallback_not_confirmation(self):
        game=self.context["games"].pop("espn-game")
        game.update(source="NBA_CDN_PREGAME_EXPECTED",nba_game_id="0022600480",
                    source_url="https://cdn.nba.com/static/json/liveData/boxscore/boxscore_0022600480.json")
        for t in game["teams"].values():t["status"]="EXPECTED"
        self.context["fallback_games"]={"espn-game":game}
        self.context["sources"]["lineups"]["status"]="unavailable"
        self.context["sources"]["lineup_fallback"]={"status":"expected","url":"https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json"}
        e=self.evidence()
        self.assertEqual((e.injury,e.role,e.lineup),("UNKNOWN","UNCERTAIN","UNCERTAIN"))
        game["teams"]["Home"]["status"]="CONFIRMED"
        with self.assertRaises(ValueError): self.evidence()
    def test_no_numeric_assumption(self):
        self.rosters["players"]["1200"]["name"]="Different Player"
        with self.assertRaises(ValueError): self.evidence()
    def run_review(self,reviewer):
        return review_capture(self.slate,Budget(12,100000),self.board,self.captured,self.context,self.rosters,reviewer,verified_settlement=self.settle,clock=lambda:self.now)
    def test_integration_sends_categories_only(self):
        calls=[]
        def reviewer(model,context):
            calls.append(context)
            return {"flags":["ROLE_UNCERTAINTY","CONTEXT_UNCERTAINTY"]}
        r=self.run_review(reviewer)
        self.assertEqual(len(calls),2)
        self.assertEqual(calls[0],{"injury":"CONFIRMED","role":"UNCERTAIN","lineup":"CONFIRMED","context":"UNKNOWN"})
        self.assertEqual(r["plays"],[])
    def test_stale_context_no_request(self):
        self.context["generated_at"]=(self.now-timedelta(days=1)).isoformat()
        r=self.run_review(lambda *a:self.fail("Unexpected request"))
        self.assertIn("AI_CONTEXT_UNAVAILABLE",r["reviewed"][0]["decision"]["reasons"])
    def game_quote(self):
        market={"key":"h2h","last_update":self.time,"line_type":"main","outcomes":[
            {"name":name,"price":-110,"last_seen_at":self.time} for name in ("Home","Away")]}
        self.board[0]["bookmakers"][0]["markets"].append(market)
        return normalize_game_pairs(self.board,self.captured,self.settle)[0]

    def test_game_evidence_rejects_changed_price_and_different_event(self):
        quote=self.game_quote()
        for bad in (replace(quote,price=-112),replace(quote,contract=replace(quote.contract,event="other"))):
            with self.assertRaises(ValueError):
                build_evidence(bad,self.board,self.captured,self.context,self.rosters,self.now,verified_settlement=self.settle)

    def test_game_cdn_fallback_never_confirms(self):
        quote=self.game_quote()
        game=self.context["games"].pop("espn-game")
        game.update(source="NBA_CDN_PREGAME_EXPECTED",nba_game_id="0022600480",
                    source_url="https://cdn.nba.com/static/json/liveData/boxscore/boxscore_0022600480.json")
        for t in game["teams"].values():
            t["status"]="EXPECTED"
        self.context["fallback_games"]={"espn-game":game}
        self.context["sources"]["lineup_fallback"]={"status":"expected","url":"https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json"}
        evidence=build_evidence(quote,self.board,self.captured,self.context,self.rosters,self.now,verified_settlement=self.settle)
        self.assertEqual((evidence.injury,evidence.role,evidence.lineup,evidence.context),("UNKNOWN","UNKNOWN","UNCERTAIN","UNKNOWN"))
        game["teams"]["Home"]["status"]="CONFIRMED"
        with self.assertRaises(ValueError):
            build_evidence(quote,self.board,self.captured,self.context,self.rosters,self.now,verified_settlement=self.settle)

    def test_same_name_wrong_lineup_team(self):
        self.context["games"]["espn-game"]["teams"]["Away"]["starters"][0]["name"]="Test Player"
        with self.assertRaises(ValueError): self.evidence()

if __name__=="__main__": unittest.main()
