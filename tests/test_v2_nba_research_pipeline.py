"""Synthetic regression. No network, real players, prices, or credentials."""
from copy import deepcopy
from dataclasses import replace
from datetime import datetime, timezone, timedelta
import unittest

from scripts.v2_ai_budget import Budget
from scripts.v2_nba_research_pipeline import run_capture
from scripts.v2_settlement_scope import PairRule, SettlementScope


class PipelineTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 31, 18, tzinfo=timezone.utc)
        self.capture = self.now-timedelta(seconds=30)
        self.seen = (self.now-timedelta(minutes=2)).isoformat()
        tip = (self.now+timedelta(hours=2)).isoformat()
        def book(key, price, opposite):
            return {"key":key, "markets":[{"key":"player_points",
                "last_update": self.seen,"line_type":"main","outcomes":[
                    {"player_id":"nba:123","description":"Test Player",
                     "name":side,"point":20.5,"price":p,"last_seen_at":self.seen}
                    for side,p in (("Over",price),("Under",opposite))]}]}
        self.board = [{"sport_key":"basketball_nba","id":"991","home_team":"Home",
                       "away_team":"Away","commence_time":tip,
                       "bookmakers":[book("hardrock",120,-140),
                           *[book(b,-160,140) for b in ("draftkings","fanduel","betmgm")]]}]
        def team(prefix,base):
            return [{"name":f"{prefix} {i}","nba_id":str(base+i),"status":"Confirmed","availability":"Active"}
                    for i in range(5)]
        home=team("Home",200); home[0]["name"]="Test Player"
        away=team("Away",300)
        self.context={"generated_at":self.seen,
            "sources":{"lineups":{"status":"ok","retrieved_at":self.seen,
                "url":"https://stats.nba.com/js/data/leaders/00_daily_lineups_20261231.json"}},
            "games":{"espn-test":{"tipoff":tip,"observed_at":self.seen,"teams":{
                t:{"status":"CONFIRMED","starters":p,"roster":[]}
                for t,p in (("Home",home),("Away",away))}}},
            "availability":{"generated_at":self.seen,"source":"ESPN","status":"ok","injuries":[]}}
        self.rosters={"generated_at":self.seen,"source":"ESPN team rosters + classifications",
                      "teams":{"Home":[],"Away":[]},"players":{}}
        for t,players in (("Home",home),("Away",away)):
            for p in players:
                pid=str(int(p["nba_id"])+1000)
                self.rosters["teams"][t].append(pid)
                self.rosters["players"][pid]={"name":p["name"],"team":t}
        self.calls=[]
        self.policy=SettlementScope("synthetic_full_game",tuple(
            PairRule(b,"player_points","synthetic","synthetic_rules",
                "synthetic_full_game","synthetic_full_game",
                self.now-timedelta(hours=1),self.now+timedelta(hours=1))
            for b in ("hardrock","draftkings","fanduel","betmgm")))

    def reviewer(self,model,context):
        self.calls.append((model,context))
        return {"flags":[name.upper()+"_UNCERTAINTY" for name,value in context.items() if value!="CONFIRMED"] or ["NO_ADDITIONAL_CONCERN"]}

    def run_capture(self,**kwargs):
        options=dict(verified_settlement=self.policy,context=self.context,
                     rosters=self.rosters,budget=Budget(12,100000),reviewer=self.reviewer,
                     clock=lambda:self.now)
        options.update(kwargs)
        return run_capture(self.board,self.capture,"synthetic-receipt",**options)

    def test_full_capture_same_decision_and_only_categories(self):
        original=deepcopy(self.board)
        r=self.run_capture()
        self.assertEqual(r["capture_status"],"ANALYZED")
        self.assertEqual((r["pairs"],r["fresh_pairs"]),(4,4))
        self.assertEqual(r["slate"]["contracts_examined"],2)
        self.assertEqual(len(r["slate"]["research_candidates"]),1)
        self.assertEqual(len(r["ai_review"]["reviewed"]),1)
        self.assertEqual(len(self.calls),2)
        for _,c in self.calls:
            self.assertEqual(c,{"injury":"CONFIRMED","role":"UNCERTAIN",
                                "lineup":"CONFIRMED","context":"UNKNOWN"})
        before=r["slate"]["research_candidates"][0]
        after=r["ai_review"]["reviewed"][0]
        self.assertEqual(before["target_quote"],after["target_quote"])
        self.assertEqual(before["comparison"],after["comparison"])
        self.assertEqual(before["decision"]["conditional_ev"],after["decision"]["conditional_ev"])
        self.assertEqual(after["decision"]["status"],"PASS")
        self.assertIn("MODEL_UNVALIDATED",after["decision"]["reasons"])
        for output in (r,r["slate"],r["ai_review"]):
            self.assertEqual(output["plays"],[])
        self.assertEqual(self.board,original)

    def add_game_markets(self, *, game_only=False):
        markets = {"h2h": (("Home", None), ("Away", None)),
                   "spreads": (("Home", -3.5), ("Away", 3.5)),
                   "totals": (("Over", 220.5), ("Under", 220.5))}
        rules=[]
        for book in self.board[0]["bookmakers"]:
            if game_only:
                book["markets"]=[]
            prices = (120, -140) if book["key"]=="hardrock" else (-160, 140)
            for code,sides in markets.items():
                book["markets"].append({"key":code,"last_update":self.seen,"line_type":"main",
                    "outcomes":[{"name":name,"point":point,"price":price,"last_seen_at":self.seen}
                        for (name,point),price in zip(sides,prices)]})
                rules.append(PairRule(book["key"],code,"synthetic","synthetic_rules",
                    self.policy.rule_id,self.policy.rule_id,self.now-timedelta(hours=1),self.now+timedelta(hours=1)))
        self.policy=replace(self.policy,rules=tuple(rules) if game_only else self.policy.rules+tuple(rules))

    def test_game_only_moneyline_spread_total(self):
        self.add_game_markets(game_only=True)
        r=self.run_capture()
        self.assertEqual(r["capture_status"],"ANALYZED")
        self.assertEqual((r["prop_pairs"],r["game_pairs"],r["fresh_game_pairs"]),(0,12,12))
        self.assertEqual(r["slate"]["contracts_examined"],6)
        self.assertEqual({x["contract"].market for x in r["slate"]["research_candidates"]},{"h2h","spreads","totals"})
        self.assertEqual(r["ai_status"],"REVIEW_QUEUE_PROCESSED")
        self.assertEqual(r["game_ai_status"],"REVIEW_QUEUE_PROCESSED")
        self.assertEqual(len(self.calls),2)
        self.assertEqual(r["ai_review"]["deferred"],2)
        for _,categories in self.calls:
            self.assertEqual(categories,{"injury":"UNKNOWN","role":"UNKNOWN","lineup":"CONFIRMED","context":"UNKNOWN"})
        self.assertEqual(r["plays"],[])
        self.assertTrue(all(x["decision"]["status"]=="PASS" for x in r["slate"]["research_candidates"]))

    def test_combined_game_and_player_share_ai_budget(self):
        self.add_game_markets()
        r=self.run_capture()
        self.assertEqual((r["pairs"],r["fresh_pairs"]),(16,16))
        self.assertEqual(r["slate"]["contracts_examined"],8)
        self.assertEqual(len(r["slate"]["research_candidates"]),4)
        self.assertEqual(len(self.calls),2)
        self.assertEqual(len(r["ai_review"]["reviewed"]),1)
        self.assertEqual(r["ai_review"]["reviewed"][0]["contract"].market,"player_points")
        self.assertEqual(r["game_ai_status"],"DEFERRED")
        self.assertEqual(r["plays"],[])

    def test_game_market_requires_own_rules_and_exact_peer_line(self):
        self.add_game_markets(game_only=True)
        self.policy=replace(self.policy,rules=tuple(x for x in self.policy.rules if x.market!="totals"))
        book=self.board[0]["bookmakers"][1]
        market=next(m for m in book["markets"] if m["key"]=="spreads")
        market["outcomes"][0]["point"]=-4.5
        market["outcomes"][1]["point"]=4.5
        r=self.run_capture(reviewer=None)
        self.assertEqual(r["settlement_excluded_pairs"],4)
        self.assertEqual({x["contract"].market for x in r["slate"]["research_candidates"]},{"h2h"})
        self.assertEqual(self.calls,[])

    def test_game_and_prop_share_one_ranked_queue(self):
        self.add_game_markets()
        r=self.run_capture(budget=Budget(18,100000))
        self.assertEqual(len(self.calls),8)
        self.assertEqual(len(r["ai_review"]["reviewed"]),4)
        self.assertEqual({x["contract"].market for x in r["ai_review"]["reviewed"]},
                         {"player_points","h2h","spreads","totals"})
        self.assertEqual(r["ai_review"]["deferred"],0)
        self.assertEqual(r["game_ai_status"],"REVIEW_QUEUE_PROCESSED")
        self.assertTrue(all(x["decision"]["status"]=="PASS" for x in r["ai_review"]["reviewed"]))
        self.assertEqual(r["plays"],[])

    def test_game_ai_stale_or_ambiguous_evidence_spends_nothing(self):
        self.add_game_markets(game_only=True)
        original=deepcopy(self.context)
        for mode in ("stale","ambiguous","wrong_fixture","bad_source","duplicate_starter"):
            with self.subTest(mode=mode):
                self.context=deepcopy(original)
                game=self.context["games"]["espn-test"]
                if mode=="stale": self.context["generated_at"]=(self.now-timedelta(minutes=16)).isoformat()
                elif mode=="ambiguous": self.context["games"]["duplicate"]=deepcopy(game)
                elif mode=="wrong_fixture": game["tipoff"]=(self.now+timedelta(hours=3)).isoformat()
                elif mode=="bad_source": self.context["sources"]["lineups"]["url"]="https://example.com/lineups"
                else: game["teams"]["Away"]["starters"][0]["nba_id"]=game["teams"]["Home"]["starters"][0]["nba_id"]
                r=self.run_capture()
                self.assertEqual(len(r["slate"]["research_candidates"]),3)
                self.assertIn("AI_CONTEXT_UNAVAILABLE",r["ai_review"]["reviewed"][0]["decision"]["reasons"])
                self.assertEqual(self.calls,[])
                self.assertEqual(r["plays"],[])

    def test_game_ai_expected_and_injury_uncertainty(self):
        self.add_game_markets(game_only=True)
        self.context["games"]["espn-test"]["teams"]["Home"]["status"]="EXPECTED"
        self.context["availability"]["injuries"]=[{"team":"Away","status":"Out"}]
        r=self.run_capture()
        self.assertEqual(len(self.calls),2)
        for _,categories in self.calls:
            self.assertEqual(categories,{"injury":"UNCERTAIN","role":"UNKNOWN","lineup":"UNCERTAIN","context":"UNKNOWN"})
        self.assertEqual(r["plays"],[])

    def test_game_ai_cannot_erase_uncertainty(self):
        self.add_game_markets(game_only=True)
        r=self.run_capture(reviewer=lambda *_:{"flags":["NO_ADDITIONAL_CONCERN"]})
        self.assertIn("AI_REVIEW_UNAVAILABLE",r["ai_review"]["reviewed"][0]["decision"]["reasons"])
        self.assertEqual(r["plays"],[])

    def test_game_market_capture_window(self):
        self.add_game_markets(game_only=True)
        self.board[0]["commence_time"]=(self.capture+timedelta(minutes=2)).isoformat()
        self.assertEqual(self.run_capture()["reason"],"NO_CONFIRMED_PAIRS")
        self.board[0]["commence_time"]=(self.capture+timedelta(hours=25)).isoformat()
        self.assertEqual(self.run_capture()["reason"],"NO_CONFIRMED_PAIRS")

    def test_missing_reference_no_review(self):
        self.board[0]["bookmakers"].pop()
        r=self.run_capture()
        self.assertEqual(r["capture_status"],"ANALYZED")
        self.assertEqual(r["ai_status"],"NO_CANDIDATES")
        self.assertEqual(self.calls,[])

    def test_missing_settlement_blocks_everything(self):
        r=self.run_capture(verified_settlement=None)
        self.assertEqual(r["reason"],"SETTLEMENT_UNVERIFIED")
        self.assertIsNone(r["slate"])
        self.assertEqual(self.calls,[])

    def test_global_string_does_not_prove_scope(self):
        self.assertEqual(self.run_capture(verified_settlement="synthetic_full_game")["reason"],
                         "SETTLEMENT_UNVERIFIED")
        self.assertEqual(self.calls,[])

    def test_asymmetric_peer_not_counted(self):
        rules=list(self.policy.rules)
        rules[1]=replace(rules[1],over_rule="early_exit_void")
        r=self.run_capture(verified_settlement=replace(self.policy,rules=tuple(rules)))
        self.assertEqual(r["settlement_excluded_pairs"],1)
        self.assertEqual(r["ai_status"],"NO_CANDIDATES")
        self.assertEqual(self.calls,[])

    def test_expired_peer_not_counted(self):
        rules=list(self.policy.rules)
        rules[1]=replace(rules[1],valid_until=self.now)
        r=self.run_capture(verified_settlement=replace(self.policy,rules=tuple(rules)))
        self.assertEqual(r["settlement_excluded_pairs"],1)
        self.assertEqual(r["ai_status"],"NO_CANDIDATES")

    def test_target_not_approved(self):
        r=self.run_capture(verified_settlement=replace(self.policy,rules=self.policy.rules[1:]))
        self.assertEqual(r["reason"],"SETTLEMENT_UNVERIFIED")
        self.assertEqual(self.calls,[])

    def test_duplicate_rule_denied(self):
        r=self.run_capture(verified_settlement=replace(self.policy,rules=self.policy.rules+(self.policy.rules[0],)))
        self.assertEqual(r["reason"],"SETTLEMENT_UNVERIFIED")
        self.assertEqual(self.calls,[])

    def test_wrong_market_does_not_authorize_points(self):
        rules=tuple(replace(rule,market="player_rebounds") for rule in self.policy.rules)
        r=self.run_capture(verified_settlement=replace(self.policy,rules=rules))
        self.assertEqual(r["reason"],"NO_SETTLEMENT_APPROVED_PAIRS")
        self.assertEqual(self.calls,[])

    def test_expired_or_future_capture(self):
        for delta in (-6,1):
            self.capture=self.now+timedelta(minutes=delta)
            r=self.run_capture()
            self.assertEqual(r["reason"],"CAPTURE_TIME_INVALID_OR_STALE")
        self.assertEqual(self.calls,[])

    def test_older_archive_pairs_not_usable_for_pricing(self):
        old=(self.now-timedelta(minutes=7)).isoformat()
        for b in self.board[0]["bookmakers"]:
            for m in b["markets"]:
                m["last_update"]=old
                for o in m["outcomes"]:o["last_seen_at"]=old
        r=self.run_capture()
        self.assertEqual(r["pairs"],4)
        self.assertEqual(r["reason"],"NO_FRESH_PAIRS")
        self.assertEqual(self.calls,[])

    def test_empty_and_duplicate_board(self):
        self.board.append(deepcopy(self.board[0]))
        self.assertEqual(self.run_capture()["reason"],"INVALID_OR_AMBIGUOUS_EVENT")
        self.board=[]
        self.assertEqual(self.run_capture()["reason"],"NO_CONFIRMED_PAIRS")
        self.assertEqual(self.calls,[])

    def test_malformed_and_non_nba(self):
        self.board[0]["bookmakers"]=[None]
        self.assertEqual(self.run_capture()["reason"],"INVALID_CAPTURE_DATA")
        self.board[0]["sport_key"]="americanfootball_nfl"
        self.assertEqual(self.run_capture()["reason"],"INVALID_OR_NON_NBA_EVENT")
        self.assertEqual(self.calls,[])

    def test_disabled_missing_and_insufficient_budget(self):
        self.assertEqual(self.run_capture(reviewer=None)["ai_status"],"DISABLED")
        self.assertEqual(self.run_capture(budget=None)["ai_status"],"BUDGET_REQUIRED")
        r=self.run_capture(budget=Budget(10,100000))
        self.assertEqual(r["ai_review"]["deferred"],1)
        self.assertEqual(r["ai_review"]["reviewed"],[])
        self.assertEqual(self.calls,[])

    def test_stale_context_retains_candidate_without_ai(self):
        self.context["generated_at"]=(self.now-timedelta(days=1)).isoformat()
        r=self.run_capture()
        self.assertEqual(len(r["slate"]["research_candidates"]),1)
        self.assertIn("AI_CONTEXT_UNAVAILABLE",r["ai_review"]["reviewed"][0]["decision"]["reasons"])
        self.assertEqual(self.calls,[])

    def test_expired_scope_stops_second_ai_call(self):
        start=self.now
        rules=tuple(replace(rule,valid_until=start+timedelta(seconds=1)) for rule in self.policy.rules)
        def review(model,context):
            result=self.reviewer(model,context)
            self.now=start+timedelta(seconds=2)
            return result
        r=self.run_capture(verified_settlement=replace(self.policy,rules=rules),reviewer=review)
        self.assertEqual(len(self.calls),1)
        self.assertIn("AI_REVIEW_UNAVAILABLE",r["ai_review"]["reviewed"][0]["decision"]["reasons"])
        self.assertEqual(r["plays"],[])

    def test_failed_ai_does_not_promote(self):
        def fail(*args):raise ValueError("synthetic unavailable")
        r=self.run_capture(reviewer=fail)
        self.assertIn("AI_REVIEW_UNAVAILABLE",r["ai_review"]["reviewed"][0]["decision"]["reasons"])
        self.assertEqual(r["plays"],[])

    def test_low_per_review_allowance_blocks(self):
        r=self.run_capture(budget=Budget(12,100000,tokens_per_review=1))
        self.assertEqual(r["ai_status"],"BLOCKED")
        self.assertEqual(self.calls,[])


if __name__=="__main__":
    unittest.main()
