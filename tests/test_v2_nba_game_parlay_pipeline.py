"""Offline integration through real Node receipt verification and joint math."""
from copy import deepcopy
from dataclasses import replace
from datetime import datetime, timezone, timedelta
import json
import subprocess
import unittest
from scripts.v2_nba_game_parlay_pipeline import run_game_sgps, run_game_parlays
from scripts.v2_parlay_pricing import TicketQuote
from scripts.v2_settlement_scope import PairRule, SettlementScope
from scripts.v2_nba_research_pipeline import run_capture

NOW=datetime(2027,1,1,14,tzinfo=timezone.utc)
NODE=r"""
const crypto=require('node:crypto'),fs=require('node:fs');
const {freeze,VERSION}=require('./game_nba_distribution_shadow');
const {seal,privateFree}=require('./game_nba_slate_receipt');
const {now,tip,legacy,fixtures}=JSON.parse(fs.readFileSync(0,'utf8'));
const iso=t=>new Date(t).toISOString(),t=Date.parse(now);
const r={key:'synthetic-key',sport:'NBA',mode:'ui-strength',group:'synthetic-group',engine_version:'synthetic-engine',model_version:'synthetic-model',
 game_id:'official-test-fixture',starts_at:tip,captured_at:iso(t-180000),home_team:'Home',away_team:'Away',draws:100000,seed:6472026,
 forecast:{basis:'simulated-score-v1',home:112,away:110,margin:2,total:222,probabilities:{home:.6,away:.4,tie:0},
 margin_interval:{p10:-10,p90:10},total_interval:{p10:210,p90:230}},grade:null};
const sim={runCount:100000,detailedGameCount:100000,audit:{passed:true},scoreBins:{joint:{'120,110':60000,'100,110':40000},
 margin:{10:60000,'-10':40000},total:{230:60000,210:40000},homePoints:{120:60000,100:40000},awayPoints:{110:100000}}};
r.nba_score_distribution=freeze(r,sim);
if(legacy){const {joint,digest,...f}=r.nba_score_distribution,p={...f,version:VERSION};
 r.nba_score_distribution={...p,digest:crypto.createHash('sha256').update(JSON.stringify(p)).digest('hex')};}
const meta={input_commit:'a'.repeat(40),engine_commit:'b'.repeat(40),started_at:iso(t-181000)};
const records=(fixtures||[{game_id:r.game_id,home_team:r.home_team,away_team:r.away_team,starts_at:r.starts_at}]).map(f=>{
 const row={...r,...f,key:'synthetic-'+f.game_id};
 row.nba_score_distribution=freeze(row,sim);
 if(legacy){const {joint,digest,...fields}=row.nba_score_distribution,p={...fields,version:VERSION};
  row.nba_score_distribution={...p,digest:crypto.createHash('sha256').update(JSON.stringify(p)).digest('hex')};}
 return privateFree(row);
});
const coverage=records.map(r=>({game_id:r.game_id,home_team:r.home_team,away_team:r.away_team,starts_at:r.starts_at,status:'CAPTURED'}));
const receipt=seal(meta,coverage,records,iso(t-179000));
const publication={status:'PREGAME_PUBLICATION_VERIFIED',artifact_id:1,artifact_digest:'sha256:'+'c'.repeat(64),
 published_at:iso(t-175000),receipt_digest:receipt.digest,sidecar_digest:'d'.repeat(64),decisions:records.length,candidates:0,promotion:false};
process.stdout.write(JSON.stringify({receipt,publication}));
"""
class FrozenGameParlayTests(unittest.TestCase):
    def setUp(self):
        self.now=NOW;self.capture=NOW-timedelta(seconds=30)
        self.tip=(NOW+timedelta(hours=2)).isoformat()
        self.seen=(NOW-timedelta(minutes=2)).isoformat()
        markets={"h2h":(("Home",None),("Away",None)),"spreads":(("Home",-3.5),("Away",3.5)),
                 "totals":(("Over",220.5),("Under",220.5))}
        books=("hardrock","draftkings","fanduel","betmgm")
        def book(b):
            prices=(120,-140) if b=="hardrock" else (-160,140)
            return {"key":b,"markets":[{"key":m,"last_update":self.seen,"line_type":"main",
              "outcomes":[{"name":s,"point":line,"price":price,"last_seen_at":self.seen}
                          for (s,line),price in zip(sides,prices)]} for m,sides in markets.items()]}
        self.board=[{"sport_key":"basketball_nba","id":"991","home_team":"Home","away_team":"Away",
                     "commence_time":self.tip,"bookmakers":[book(b) for b in books]}]
        self.policy=SettlementScope("synthetic_full_game",tuple(
             PairRule(b,m,"synthetic","synthetic_rules","synthetic_full_game","synthetic_full_game",
                      NOW-timedelta(hours=1),NOW+timedelta(hours=1)) for b in books for m in markets))
        self.receipt,self.publication=self.frozen()
    def frozen(self,legacy=False,fixtures=None):
        r=subprocess.run(["node","-e",NODE],input=json.dumps({"now":NOW.isoformat(),"tip":self.tip,"legacy":legacy,"fixtures":fixtures}),
                         text=True,capture_output=True,check=True)
        p=json.loads(r.stdout);return p["receipt"],p["publication"]
    def run_sgps(self,**kw):
        opts=dict(verified_settlement=self.policy,receipt=self.receipt,publication=self.publication,
                  legs=3,clock=lambda:self.now)
        opts.update(kw)
        return run_game_sgps(self.board,self.capture,"synthetic-board",**opts)
    def contracts(self):
        result=run_capture(self.board,self.capture,"synthetic-board",verified_settlement=self.policy,clock=lambda:self.now)
        return tuple(x["contract"] for x in result["slate"]["research_candidates"])
    def test_exact_correlated_three_market_ticket(self):
        old=deepcopy(self.receipt)
        quote=TicketQuote(self.contracts(),"hardrock",500,NOW)
        out=self.run_sgps(ticket_quotes=(quote,))
        self.assertEqual(out["eligible_combinations"],1)
        t=out["tickets"][0];self.assertEqual(t["joint_status"],"JOINT_RESEARCH_VERIFIED")
        self.assertEqual(t["joint"]["all_win_count"],60000)
        self.assertEqual(t["joint"]["all_win_probability"],.6)
        self.assertNotEqual(t["joint"]["all_win_probability"],.6**3)
        self.assertTrue(t["diagnostics"]["target_range"])
        self.assertIsNone(t["diagnostics"]["expected_return"])
        self.assertFalse(t["joint"]["settlement_verified"]);self.assertFalse(out["promotion"])
        self.assertEqual(out["plays"],[]);self.assertEqual(old,self.receipt)
        self.assertGreater(t["research_lower_return_assuming_other_outcomes_lose"],0)
    def test_no_combined_quote_has_joint_but_no_payout(self):
        t=self.run_sgps()["tickets"][0]
        self.assertEqual(t["joint_status"],"JOINT_RESEARCH_VERIFIED")
        self.assertIn("ACTUAL_TICKET_QUOTE_REQUIRED",t["diagnostics"]["reasons"])
        self.assertNotIn("research_lower_return_assuming_other_outcomes_lose",t)
    def test_only_exact_valid_combined_quote(self):
        q=TicketQuote(self.contracts(),"hardrock",500,NOW)
        t=self.run_sgps(ticket_quotes=(q,q))["tickets"][0]
        self.assertEqual(t["quote_status"],"INVALID_OR_AMBIGUOUS_COMBINED_QUOTE")
        self.assertIsNone(t["diagnostics"])
        for wrong in (replace(q,book="draftkings"),replace(q,observed=NOW-timedelta(minutes=3))):
            t=self.run_sgps(ticket_quotes=(wrong,))["tickets"][0]
            self.assertEqual(t["quote_status"],"INVALID_OR_AMBIGUOUS_COMBINED_QUOTE")
        t=self.run_sgps(ticket_quotes=(replace(q,contracts=q.contracts[:2]),))["tickets"][0]
        self.assertIn("ACTUAL_TICKET_QUOTE_REQUIRED",t["diagnostics"]["reasons"])
    def test_frozen_legacy_and_wrong_receipt(self):
        receipt,pub=self.frozen(legacy=True)
        t=self.run_sgps(receipt=receipt,publication=pub)["tickets"][0]
        self.assertEqual(t["joint_status"],"JOINT_DISTRIBUTION_UNAVAILABLE");self.assertIsNone(t["diagnostics"])
        bad=deepcopy(self.receipt);bad["records"][0]["forecast"]["home"]=999
        t=self.run_sgps(receipt=bad)["tickets"][0]
        self.assertEqual(t["joint_status"],"FROZEN_RECEIPT_UNVERIFIED");self.assertIsNone(t["joint"])
    def test_publication_and_fixture_holds(self):
        for p in (None,{**self.publication,"receipt_digest":"f"*64},
                  {**self.publication,"published_at":self.now.isoformat()}):
            t=self.run_sgps(publication=p)["tickets"][0]
            self.assertEqual(t["joint_status"],"PUBLICATION_UNVERIFIED")
        self.board[0]["commence_time"]=(NOW+timedelta(hours=3)).isoformat()
        t=self.run_sgps()["tickets"][0]
        self.assertEqual(t["joint_status"],"FIXTURE_UNVERIFIED")
    def test_quote_precedes_publication(self):
        old=(NOW-timedelta(seconds=176)).isoformat()
        for b in self.board[0]["bookmakers"]:
            for m in b["markets"]:
                m["last_update"]=old
                for o in m["outcomes"]:o["last_seen_at"]=old
        t=self.run_sgps()["tickets"][0]
        self.assertEqual(t["joint_status"],"QUOTE_CHRONOLOGY_UNVERIFIED")
        self.assertIsNone(t["diagnostics"])
    def test_two_leg_combinations_and_scope(self):
        out=self.run_sgps(legs=2)
        self.assertEqual(out["eligible_combinations"],3)
        self.assertTrue(all(t["joint_status"]=="JOINT_RESEARCH_VERIFIED" for t in out["tickets"]))
        self.assertEqual(self.run_sgps(verified_settlement=None)["reason"],"SETTLEMENT_UNVERIFIED")
        self.assertEqual(self.run_sgps(verified_settlement=None)["tickets"],[])
        self.now+=timedelta(minutes=6)
        self.assertEqual(self.run_sgps()["reason"],"CAPTURE_TIME_INVALID_OR_STALE")

    def test_duplicate_provider_fixture_holds_both(self):
        other=deepcopy(self.board[0]);other["id"]="992";self.board.append(other)
        out=self.run_sgps()
        self.assertEqual(out["eligible_combinations"],2)
        self.assertTrue(all(t["joint_status"]=="FIXTURE_UNVERIFIED" and t["joint"] is None for t in out["tickets"]))

    def test_evaluation_cannot_outlive_capture_or_scope(self):
        times=iter((NOW,NOW+timedelta(minutes=6)))
        t=self.run_sgps(clock=lambda:next(times))["tickets"][0]
        self.assertEqual(t["joint_status"],"EVALUATION_EXPIRED");self.assertIsNone(t["diagnostics"])
        policy=replace(self.policy,rules=tuple(replace(r,valid_until=NOW+timedelta(seconds=1)) for r in self.policy.rules))
        times=iter((NOW,NOW+timedelta(seconds=2)))
        t=self.run_sgps(verified_settlement=policy,clock=lambda:next(times))["tickets"][0]
        self.assertEqual(t["joint_status"],"EVALUATION_EXPIRED")

    def add_second_game(self,with_receipt=True):
        other=deepcopy(self.board[0]);other["id"]="992";other["home_team"]="Home Two";other["away_team"]="Away Two"
        other["commence_time"]=(NOW+timedelta(hours=3)).isoformat()
        for b in other["bookmakers"]:
            for m in b["markets"]:
                for o in m["outcomes"]:
                    if o["name"] in ("Home","Away"): o["name"]+=" Two"
        self.board.append(other)
        if with_receipt:
            fixtures=[{"game_id":"official-"+str(e["id"]),"home_team":e["home_team"],"away_team":e["away_team"],
                       "starts_at":e["commence_time"]} for e in self.board]
            self.receipt,self.publication=self.frozen(fixtures=fixtures)
    def multi(self,**kw):
        opts=dict(verified_settlement=self.policy,receipt=self.receipt,publication=self.publication,legs=2,
                  kind="MULTI_GAME",clock=lambda:self.now)
        opts.update(kw)
        return run_game_parlays(self.board,self.capture,"synthetic-board",**opts)
    def test_multi_game_bounds_with_exact_combined_quote(self):
        self.add_second_game()
        selected=tuple(c for c in self.contracts() if c.market=="h2h")
        out=self.multi(ticket_quotes=(TicketQuote(selected,"hardrock",500,NOW),))
        self.assertEqual(out["eligible_combinations"],9)
        self.assertEqual(len(out["tickets"]),9)
        priced=[t for t in out["tickets"] if "research_return_bounds_assuming_other_outcomes_lose" in t]
        self.assertEqual(len(priced),1)
        j=priced[0]["joint"]
        self.assertEqual(priced[0]["joint_status"],"CROSS_GAME_BOUNDS_ONLY")
        self.assertIsNone(j["all_win_probability"])
        self.assertAlmostEqual(j["all_win_probability_bounds"][0],.2)
        self.assertAlmostEqual(j["all_win_probability_bounds"][1],.6)
        self.assertLess(j["monte_carlo_bounds"][0],.2);self.assertGreater(j["monte_carlo_bounds"][1],.6)
        self.assertFalse(j["cross_game_dependence_verified"])
        self.assertIsNone(priced[0]["diagnostics"]["expected_return"])
        self.assertAlmostEqual(priced[0]["research_return_bounds_assuming_other_outcomes_lose"][0],.2*6-1)
        for t in out["tickets"]:
            self.assertEqual(t["joint_status"],"CROSS_GAME_BOUNDS_ONLY")
            self.assertIsNone(t["joint"]["all_win_probability"])
        self.assertEqual(out["plays"],[]);self.assertFalse(out["promotion"])
    def test_mixed_group_uses_same_game_correlation_not_independent_legs(self):
        self.add_second_game()
        out=self.multi(kind="MIXED",legs=3)
        self.assertEqual(out["eligible_combinations"],18)
        for t in out["tickets"]:
            j=t["joint"]
            self.assertEqual(j["game_groups"],2)
            self.assertAlmostEqual(j["all_win_probability_bounds"][0],.2)
            self.assertAlmostEqual(j["all_win_probability_bounds"][1],.6)
            self.assertIn("ACTUAL_TICKET_QUOTE_REQUIRED",t["diagnostics"]["reasons"])
    def test_missing_game_holds_entire_ticket(self):
        self.add_second_game(with_receipt=False)
        out=self.multi()
        self.assertEqual(out["eligible_combinations"],9)
        for t in out["tickets"]:
            self.assertEqual(t["joint_status"],"GAME_GROUP_EVIDENCE_HELD")
            self.assertIn("FIXTURE_UNVERIFIED",t["group_statuses"])
            self.assertIsNone(t["joint"]);self.assertIsNone(t["diagnostics"])
    def test_group_batch_deduplicates_single_game_evidence(self):
        from scripts.v2_nba_game_parlay_pipeline import _group_tickets
        from scripts.v2_parlay_candidates import construct
        self.add_second_game()
        r=run_capture(self.board,self.capture,"synthetic-board",verified_settlement=self.policy,clock=lambda:self.now)
        pool=[(x["target_quote"],x["decision"]["conservative_conditional_ev"]) for x in r["slate"]["research_candidates"]]
        built=construct(pool,self.now,legs=2,kind="MULTI_GAME")
        groups,layout=_group_tickets(built["tickets"])
        self.assertEqual(len(groups),6)
        self.assertEqual(len(layout),9)
        self.assertTrue(all(len(x)==2 for x in layout))
    def test_multi_bounds_can_be_zero_and_never_claim_independence(self):
        from scripts.v2_nba_game_parlay_pipeline import _cross_game_bounds
        result=_cross_game_bounds([{"draws":100000,"all_win_probability":.5} for _ in range(4)])
        self.assertEqual(result["all_win_probability_bounds"],[0,.5])
        self.assertIsNone(result["all_win_probability"])
        self.assertFalse(result["validated"])

    def test_legacy_single_leg_groups_valid_but_legacy_mixed_groups_held(self):
        self.add_second_game()
        fixtures=[{"game_id":"official-"+str(e["id"]),"home_team":e["home_team"],"away_team":e["away_team"],
                   "starts_at":e["commence_time"]} for e in self.board]
        self.receipt,self.publication=self.frozen(legacy=True,fixtures=fixtures)
        out=self.multi()
        self.assertTrue(all(t["joint_status"]=="CROSS_GAME_BOUNDS_ONLY" for t in out["tickets"]))
        for t in out["tickets"]: self.assertAlmostEqual(t["joint"]["all_win_probability_bounds"][0],.2)
        out=self.multi(legs=3,kind="MIXED")
        self.assertTrue(all(t["joint_status"]=="GAME_GROUP_EVIDENCE_HELD" for t in out["tickets"]))
        self.assertTrue(all("JOINT_DISTRIBUTION_UNAVAILABLE" in t["group_statuses"] for t in out["tickets"]))

    def integrated(self,**kw):
        from scripts.v2_nba_prop_parlay_pipeline import run_prop_parlays
        opts=dict(verified_settlement=self.policy,evidence=[],game_receipt=self.receipt,
                  game_publication=self.publication,include_game_tickets=True,include_private_feed=True,
                  legs=3,clock=lambda:self.now)
        opts.update(kw)
        return run_prop_parlays(self.board,self.capture,"synthetic-board",**opts)
    def test_game_only_ticket_reaches_private_projection(self):
        from scripts.v2_nba_private_feed_publish import projection
        self.assertEqual(self.integrated(include_game_tickets=False)["tickets"],[])
        out=self.integrated()
        self.assertEqual(out["eligible_game_combinations"],1)
        self.assertEqual(out["eligible_player_combinations"],0)
        t=out["private_feed"]["tickets"][0]
        self.assertEqual(t["joint_status"],"JOINT_RESEARCH_VERIFIED")
        self.assertEqual(t["all_win_probability"],.6)
        self.assertEqual(t["combined_quote_status"],"ACTUAL_TICKET_QUOTE_REQUIRED")
        f=out["private_feed"]
        self.assertEqual({f["candidates"][i]["market"] for i in t["legs"]},{"h2h","spreads","totals"})
        self.assertEqual(projection(f,self.capture,NOW),f)
        self.assertFalse(f["promotion"]);self.assertEqual(f["plays"],[])
        forged=deepcopy(f);forged["tickets"][0]["joint_status"]="ALIGNED_RESEARCH_VERIFIED"
        with self.assertRaises(ValueError):projection(forged,self.capture,NOW)
        missing=self.integrated(game_receipt=None)["private_feed"]
        self.assertEqual(missing["tickets"][0]["joint_status"],"FROZEN_RECEIPT_UNVERIFIED")
        self.assertIsNone(missing["tickets"][0]["all_win_probability"])
        self.assertEqual(projection(missing,self.capture,NOW),missing)
    def test_game_only_multi_and_mixed_private_bounds_never_point_probability(self):
        from scripts.v2_nba_private_feed_publish import projection
        self.add_second_game()
        for kind,legs,n in (("MULTI_GAME",2,9),("MIXED",3,18)):
            out=self.integrated(kind=kind,legs=legs)
            self.assertEqual(out["eligible_game_combinations"],n)
            f=out["private_feed"]
            self.assertEqual(len(f["tickets"]),n)
            self.assertTrue(all(t["joint_status"]=="CROSS_GAME_BOUNDS_ONLY" and
                                t["all_win_probability"] is None for t in f["tickets"]))
            self.assertEqual(projection(f,self.capture,NOW),f)
