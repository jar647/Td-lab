"""Synthetic private board through real aligned Node bridge; no network."""
from copy import deepcopy
from datetime import datetime, timezone, timedelta
import json
import subprocess
import unittest
from scripts.v2_nba_prop_parlay_pipeline import run_prop_sgps, run_prop_parlays, validate_joint
from scripts.v2_settlement_scope import PairRule, SettlementScope
from test_v2_nba_game_parlay_pipeline import NODE as GAME_NODE

NOW=datetime(2027,1,1,15,tzinfo=timezone.utc)
NODE=r"""
const {sealAligned}=require('./game_nba_aligned_prop_evidence');
const {tip,now}=JSON.parse(require('fs').readFileSync(0,'utf8'));
const t=Date.parse(now),started=t-180000,iso=x=>new Date(x).toISOString(),N=100000,
 f={game_id:'999',home_team:'Home',away_team:'Away',starts_at:tip},
 game={id:'999',home:'Home',away:'Away',date:tip,status:'STATUS_SCHEDULED'},
 roster={generated_at:iso(started-1000),teams:{Home:['123'],Away:['789']}},
 m={...f,provider_event_id:null,players:[{provider_player_id:'nba:100',model_player_id:'123',team:'Home',name_key:'alpha player',
 source:'synthetic test crosswalk',verified_at:iso(started-1000),valid_until:iso(Date.parse(tip)+1000)}]},
 inputTimes={games:roster.generated_at,injuries:roster.generated_at,rosters:roster.generated_at},fill=fn=>Array.from({length:N},(_,i)=>fn(i%4)),
 samples=fill(i=>[20,10,0,15][i]),row={playerId:'123',name:'Alpha Player',team:'Home',market:'points',side:'over',samples,gameId:'999',
 outcomeSetId:'one-synthetic-run',inputTimes,eligible:true,reviewRequired:false,
 roleEvidence:{eligible:true,roleStatus:'SUPPORTED',playerId:'123',team:'Home',status:'ACTIVE',holdReasons:[]}};
const analysis={reason:null,generatedAt:iso(started),model:'synthetic',inputTimes,rows:[row],playerMinutes:{'123':fill(i=>i===2?0:32)},
 gameOutcomes:{gameId:'999',homeTeam:'Home',awayTeam:'Away',date:tip,status:'STATUS_SCHEDULED',outcomeSetId:'one-synthetic-run',
 inputTimes,home:fill(i=>[110,90,105,100][i]),away:fill(i=>[100,110,100,105][i])}};
const receipt=sealAligned(game,roster,m,analysis,started,started+1000);
process.stdout.write(JSON.stringify({receipt,publication:{status:'PRIVATE_PREGAME_PUBLICATION_VERIFIED',
 receipt_digest:receipt.digest,object_digest:require('node:crypto').createHash('sha256').update(JSON.stringify(receipt)).digest('hex'),published_at:iso(started+2000)}}));
"""
class PropParlayTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tip=(NOW+timedelta(hours=2)).isoformat()
        x=subprocess.run(["node","-e",NODE],input=json.dumps({"tip":cls.tip,"now":NOW.isoformat()}),text=True,capture_output=True,check=True)
        cls.evidence=json.loads(x.stdout)
    def setUp(self):
        self.seen=(NOW-timedelta(minutes=2)).isoformat()
        self.capture=NOW-timedelta(seconds=30)
        books=("hardrock","draftkings","fanduel","betmgm")
        def book(b):
            prices=(120,-140) if b=="hardrock" else (-160,140)
            return {"key":b,"markets":[{"key":"h2h","last_update":self.seen,"line_type":"main",
                "outcomes":[{"name":s,"price":p,"last_seen_at":self.seen} for s,p in zip(("Home","Away"),prices)]},
                {"key":"player_points","last_update":self.seen,"line_type":"main","outcomes":[
                    {"name":s,"point":15,"price":p,"player_id":"nba:100","description":"Alpha Player","last_seen_at":self.seen} for s,p in zip(("Over","Under"),prices)]}]}
        self.board=[{"sport_key":"basketball_nba","id":"991","home_team":"Home","away_team":"Away",
                     "commence_time":self.tip,"bookmakers":[book(b) for b in books]}]
        self.policy=SettlementScope("synthetic_scope",tuple(PairRule(b,m,"test","test","synthetic_scope","synthetic_scope",
         NOW-timedelta(hours=1),NOW+timedelta(hours=1)) for b in books for m in ("h2h","player_points")))
    def run_sgp(self,**kw):
        opts=dict(verified_settlement=self.policy,evidence=[self.evidence],clock=lambda:NOW)
        opts.update(kw)
        return run_prop_sgps(self.board,self.capture,"synthetic-board",**opts)
    def test_market_specific_pair_rules_isolate_asymmetric_peer(self):
        from scripts.v2_nba_research_pipeline import run_capture
        # An extra peer can supply valid three-book evidence only when
        # separately approved for the specific market. DK's asymmetric
        # player terms must not invalidate its verified game terms.
        books=self.board[0]["bookmakers"]
        extra=deepcopy(books[2]);extra["key"]="pinnacle";books.append(extra)
        rules=[]
        for b in books:
            k=b["key"]
            for m,fp in (("h2h","game-win"),("player_points","points-action")):
                over="early-exit-void" if k=="draftkings" and m=="player_points" else fp
                rules.append(PairRule(k,m,"synthetic","synthetic",over,fp,
                    NOW-timedelta(hours=1),NOW+timedelta(hours=1)))
        scope=SettlementScope("audit-v1",tuple(rules),(("h2h","game-win"),("player_points","points-action")))
        def run():return run_capture(self.board,self.capture,"synthetic-board",verified_settlement=scope,clock=lambda:NOW)
        result=run();rows={r["contract"].market:r for r in result["slate"]["research_candidates"]}
        self.assertEqual(set(rows),{"player_points","h2h"})
        self.assertEqual(rows["player_points"]["comparison"]["reference_count"],3)
        self.assertEqual(rows["h2h"]["comparison"]["reference_count"],4)
        self.assertEqual(rows["h2h"]["contract"].settlement,scope.comparison_id())
        self.assertEqual(result["settlement_excluded_pairs"],1)
        self.assertEqual(result["plays"],[])
        books.pop()
        result=run();rows={r["contract"].market:r for r in result["slate"]["research_candidates"]}
        self.assertEqual(set(rows),{"h2h"})
        self.assertEqual(rows["h2h"]["comparison"]["reference_count"],3)
        self.assertEqual(result["plays"],[])
    def test_board_to_aligned_ticket(self):
        x=self.run_sgp()
        self.assertEqual(x["eligible_combinations"],1)
        t=x["tickets"][0]
        self.assertEqual(t["joint_status"],"ALIGNED_RESEARCH_VERIFIED")
        self.assertEqual(t["joint"]["all_win_probability"],.25)
        self.assertTrue(any("no_action" in b["outcomes"] for b in t["joint"]["outcome_counts"]))
        self.assertIsNone(t["diagnostics"]);self.assertEqual(x["plays"],[]);self.assertFalse(x["promotion"])
    def private_feed(self,**kw):
        opts=dict(verified_settlement=self.policy,evidence=[self.evidence],clock=lambda:NOW,
                  include_private_feed=True)
        opts.update(kw)
        return run_prop_parlays(self.board,self.capture,"synthetic-board",**opts)["private_feed"]
    def test_private_feed_projection(self):
        self.assertNotIn("private_feed",self.run_sgp())
        f=self.private_feed()
        self.assertEqual(f["status"],"RESEARCH_ONLY")
        self.assertFalse(f["promotion"]);self.assertEqual(f["plays"],[])
        self.assertEqual(len(f["candidates"]),2)
        rows={r["market"]:r for r in f["candidates"]}
        self.assertEqual(rows["h2h"]["selection"],"Home")
        self.assertIsNone(rows["h2h"]["line"])
        self.assertEqual(rows["player_points"]["selection"],"Alpha Player over")
        self.assertEqual(rows["player_points"]["line"],15)
        for r in rows.values():
            self.assertEqual(r["american_price"],120)
            self.assertEqual(r["reference_count"],3)
            self.assertEqual(r["expires_at"],(NOW+timedelta(minutes=3)).isoformat())
            self.assertEqual(r["status"],"RESEARCH_ONLY")
        self.assertEqual(len(f["tickets"]),1)
        self.assertEqual(f["tickets"][0]["all_win_probability"],.25)
        self.assertEqual(f["tickets"][0]["combined_quote_status"],"ACTUAL_TICKET_QUOTE_REQUIRED")
        self.assertEqual(set(f["tickets"][0]["legs"]),{0,1})
        self.assertEqual(f["expires_at"],(NOW+timedelta(minutes=3)).isoformat())
        s=json.dumps(f)
        for forbidden in ("nba:100","synthetic-board","draftkings","receipt_digest","outcome_counts"):
            self.assertNotIn(forbidden,s)
    def test_private_feed_holds_expired_quotes_and_scope(self):
        clock=iter((NOW,NOW+timedelta(minutes=4)))
        f=self.private_feed(clock=lambda:next(clock))
        self.assertEqual(f["status"],"HELD")
        self.assertEqual(f["candidates"],[]);self.assertEqual(f["tickets"],[])
        f=self.private_feed(verified_settlement=None)
        self.assertEqual(f["status"],"HELD")
        self.assertEqual(f["candidates"],[]);self.assertEqual(f["tickets"],[])
    def test_private_feed_preserves_missing_evidence_hold(self):
        f=self.private_feed(evidence=[])
        self.assertEqual(len(f["tickets"]),1)
        self.assertEqual(f["tickets"][0]["joint_status"],"ALIGNED_RECEIPT_UNVERIFIED")
        self.assertIsNone(f["tickets"][0]["all_win_probability"])
        self.assertFalse(f["promotion"]);self.assertEqual(f["plays"],[])
    def test_private_feed_holds_duplicate_fixture(self):
        b=deepcopy(self.board[0]);b["id"]="992";self.board.append(b)
        f=self.private_feed()
        self.assertEqual(f["status"],"HELD")
        self.assertEqual(f["reason"],"AMBIGUOUS_FIXTURE")
        self.assertEqual(f["candidates"],[])
    def test_no_evidence_duplicate_evidence_wrong_identity(self):
        for evidence in ([],[self.evidence,self.evidence]):
            self.assertEqual(self.run_sgp(evidence=evidence)["tickets"][0]["joint_status"],"ALIGNED_RECEIPT_UNVERIFIED")
        for b in self.board[0]["bookmakers"]:
            for o in b["markets"][1]["outcomes"]: o["player_id"]="nba:123"
        self.assertEqual(self.run_sgp()["tickets"][0]["joint_status"],"PLAYER_IDENTITY_UNVERIFIED")
    def test_provider_name_mismatch_is_held(self):
        for b in self.board[0]["bookmakers"]:
            if b["key"]=="hardrock":
                for o in b["markets"][1]["outcomes"]: o["description"]="Wrong Player"
        self.assertEqual(self.run_sgp()["tickets"][0]["joint_status"],"PLAYER_IDENTITY_UNVERIFIED")
    def test_scope_and_expired_evaluation(self):
        self.assertEqual(self.run_sgp(verified_settlement=None)["tickets"],[])
        clock=iter((NOW,NOW+timedelta(minutes=6)))
        self.assertEqual(self.run_sgp(clock=lambda:next(clock))["tickets"][0]["joint_status"],"EVALUATION_EXPIRED")
    def test_duplicate_fixture(self):
        b=deepcopy(self.board[0]);b["id"]="992";self.board.append(b)
        rows=self.run_sgp()["tickets"]
        self.assertEqual(len(rows),2)
        self.assertTrue(all(r["joint"] is None for r in rows))
    def test_validator_rejects_wrong_bins_and_promotion(self):
        t=self.run_sgp()["tickets"][0];r={"status":t["joint_status"],"joint":t["joint"]}
        for key,value in (("all_win_probability",.9),("promotion",True),("all_win_count",True)):
            bad=deepcopy(r);bad["joint"][key]=value
            with self.assertRaises(ValueError):validate_joint(bad,2)


    def second_game(self,props=True,game=True,spreads=False):
        b=deepcopy(self.board[0]);b["id"]="992";b["home_team"]="Home Two";b["away_team"]="Away Two"
        b["commence_time"]=(NOW+timedelta(hours=3)).isoformat()
        for book in b["bookmakers"]:
            for market in book["markets"]:
                for o in market["outcomes"]:
                    if o["name"] in ("Home","Away"):o["name"]+=" Two"
                    if o.get("player_id"):
                        o.update(player_id="nba:200",description="Beta Player")
            if spreads:
                market=deepcopy(book["markets"][0]);market["key"]="spreads"
                for o,line in zip(market["outcomes"],(-3.5,3.5)):o["point"]=line
                book["markets"].append(market)
            book["markets"]=[m for m in book["markets"] if (props or m["key"]!="player_points") and (game or m["key"]!="h2h")]
        if spreads:
            self.policy=SettlementScope(self.policy.rule_id,self.policy.rules+tuple(
                PairRule(b["key"],"spreads","test","test",self.policy.rule_id,self.policy.rule_id,NOW-timedelta(hours=1),NOW+timedelta(hours=1))
                for b in b["bookmakers"]))
        self.board.append(b)
        code=NODE.replace("'Home'","'Home Two'").replace("'Away'","'Away Two'").replace("teams:{Home:","teams:{'Home Two':").replace(",Away:",",'Away Two':")
        code=code.replace("'999'","'998'").replace("'123'","'456'").replace("'789'","'987'")
        code=code.replace("nba:100","nba:200").replace("Alpha Player","Beta Player").replace("alpha player","beta player").replace("[20,10,0,15]","[20,30,0,15]")
        x=subprocess.run(["node","-e",code],input=json.dumps({"tip":b["commence_time"],"now":NOW.isoformat()}),text=True,capture_output=True,check=True)
        return json.loads(x.stdout)
    def frozen(self,legacy=False):
        fixtures=[{"game_id":"official-"+e["id"],"home_team":e["home_team"],"away_team":e["away_team"],"starts_at":e["commence_time"]} for e in self.board]
        p=subprocess.run(["node","-e",GAME_NODE],input=json.dumps({"now":NOW.isoformat(),"tip":self.tip,"legacy":legacy,"fixtures":fixtures}),text=True,capture_output=True,check=True)
        return json.loads(p.stdout)
    def mixed(self,**kw):
        opts=dict(verified_settlement=self.policy,evidence=[self.evidence],clock=lambda:NOW,kind="MIXED",legs=3)
        opts.update(kw)
        return run_prop_parlays(self.board,self.capture,"synthetic-board",**opts)
    def remove_market(self,event,market):
        for b in self.board[event]["bookmakers"]:b["markets"]=[m for m in b["markets"] if m["key"]!=market]
    def assert_bounds(self,row,lower,upper):
        self.assertEqual(row["joint_status"],"CROSS_GAME_BOUNDS_ONLY")
        j=row["joint"];self.assertEqual(j["all_win_probability_bounds"],[lower,upper])
        self.assertIsNone(j["all_win_probability"]);self.assertFalse(j["cross_game_dependence_verified"])
        self.assertFalse(j["settlement_verified"]);self.assertFalse(j["promotion"]);self.assertIsNone(row["diagnostics"])
    def test_multi_player_props_different_games(self):
        second=self.second_game(game=False);self.remove_market(0,"h2h")
        x=self.mixed(kind="MULTI_GAME",legs=2,evidence=[self.evidence,second])
        self.assertEqual(x["eligible_combinations"],1)
        t=x["tickets"][0];self.assert_bounds(t,0,.25)
        self.assertEqual([g["all_win_probability"] for g in t["joint"]["game_group_probabilities"]],[.25,.5])
        self.assertEqual([g["no_action_draws"] for g in t["group_diagnostics"]],[25000,25000])
        self.assertEqual(x["plays"],[])
    def test_mixed_player_game_group_and_frozen_game_single(self):
        self.second_game(props=False)
        frozen=self.frozen(legacy=True)
        t=self.mixed(game_receipt=frozen["receipt"],game_publication=frozen["publication"])["tickets"][0]
        self.assert_bounds(t,0,.25)
        self.assertEqual(t["group_statuses"],["ALIGNED_RESEARCH_VERIFIED","JOINT_RESEARCH_VERIFIED"])
        self.assertEqual([g["all_win_probability"] for g in t["joint"]["game_group_probabilities"]],[.25,.6])
        self.assertEqual([g["source"] for g in t["group_diagnostics"]],["ALIGNED_PLAYER_GAME","FROZEN_GAME_SCORE"])
    def test_mixed_two_game_markets_must_have_joint_score_evidence(self):
        self.second_game(props=False,spreads=True);self.remove_market(0,"h2h")
        for legacy in (False,True):
            frozen=self.frozen(legacy=legacy)
            t=self.mixed(game_receipt=frozen["receipt"],game_publication=frozen["publication"])["tickets"][0]
            if legacy:
                self.assertEqual(t["joint_status"],"GAME_GROUP_EVIDENCE_HELD")
                self.assertIn("JOINT_DISTRIBUTION_UNAVAILABLE",t["group_statuses"])
                self.assertIsNone(t["joint"])
            else:
                self.assert_bounds(t,0,.25)
                self.assertIn("FROZEN_GAME_SCORE",[g["source"] for g in t["group_diagnostics"]])
    def test_missing_group_holds_entire_ticket(self):
        self.second_game(game=False);self.remove_market(0,"h2h")
        t=self.mixed(kind="MULTI_GAME",legs=2)["tickets"][0]
        self.assertEqual(t["joint_status"],"GAME_GROUP_EVIDENCE_HELD")
        self.assertIsNone(t["joint"]);self.assertNotIn("group_diagnostics",t)
    def test_missing_game_receipt_holds_game_only_group(self):
        self.second_game(props=False)
        t=self.mixed()["tickets"][0]
        self.assertEqual(t["joint_status"],"GAME_GROUP_EVIDENCE_HELD")
        self.assertIsNone(t["joint"])
    def test_expiry_while_evaluation_running(self):
        code=NODE.replace("valid_until:iso(Date.parse(tip)+1000)","valid_until:iso(t+1000)")
        p=subprocess.run(["node","-e",code],input=json.dumps({"tip":self.tip,"now":NOW.isoformat()}),text=True,capture_output=True,check=True)
        clock=iter((NOW,NOW+timedelta(seconds=2)))
        t=self.run_sgp(evidence=[json.loads(p.stdout)],clock=lambda:next(clock))["tickets"][0]
        self.assertEqual(t["joint_status"],"EVALUATION_EXPIRED");self.assertIsNone(t["joint"])
    def test_reversed_duplicate_fixture_holds(self):
        b=deepcopy(self.board[0]);b["id"]="992";b["home_team"],b["away_team"]=b["away_team"],b["home_team"]
        self.board.append(b)
        rows=self.run_sgp()["tickets"]
        self.assertEqual(len(rows),2)
        self.assertTrue(all(t["joint_status"]=="FIXTURE_UNVERIFIED" for t in rows))
    def test_no_action_never_allowed_on_game_leg(self):
        t=self.run_sgp()["tickets"][0];r={"status":t["joint_status"],"joint":deepcopy(t["joint"])}
        markets=[q.contract.market for q in t["legs"]]
        index=markets.index("h2h")
        b=next(b for b in r["joint"]["outcome_counts"] if "no_action" in b["outcomes"])
        b["outcomes"][index]="no_action"
        with self.assertRaises(ValueError):validate_joint(r,2,markets)
    def test_six_game_ticket_returns_bounds_not_independence(self):
        self.second_game(props=False)
        self.remove_market(0,"h2h")
        for i in range(3,7):
            event=deepcopy(self.board[1]);event["id"]=str(990+i)
            event["home_team"]="Home "+str(i);event["away_team"]="Away "+str(i)
            event["commence_time"]=(NOW+timedelta(hours=i)).isoformat()
            for b in event["bookmakers"]:
                for o,name in zip(b["markets"][0]["outcomes"],(event["home_team"],event["away_team"])):o["name"]=name
            self.board.append(event)
        frozen=self.frozen()
        x=self.mixed(kind="MULTI_GAME",legs=6,game_receipt=frozen["receipt"],game_publication=frozen["publication"])
        self.assertEqual(x["eligible_combinations"],1)
        t=x["tickets"][0];self.assert_bounds(t,0,.25)
        self.assertEqual(t["joint"]["game_groups"],6)
        self.assertEqual(len(t["group_diagnostics"]),6)
        self.assertEqual(sum(len(g["leg_indices"]) for g in t["group_diagnostics"]),6)
    def test_search_truncation_is_explicit(self):
        second=self.second_game()
        frozen=self.frozen()
        x=self.mixed(kind="MULTI_GAME",legs=2,max_tickets=1,evidence=[self.evidence,second],
                     game_receipt=frozen["receipt"],game_publication=frozen["publication"])
        self.assertEqual(x["eligible_combinations"],3)
        self.assertEqual(len(x["tickets"]),1)
        self.assertTrue(x["search_truncated"])

    def test_expanded_opt_in_and_settlement_gate(self):
        from scripts.v2_nba_prop_markets import MODEL_PROP_MARKETS, CORE_PROP_MARKETS
        from scripts.nba_crossbook_capture import normalize
        from scripts.v2_nba_research_pipeline import run_capture
        from scripts.v2_nba_pair_adapter import normalize_pairs
        market="player_points_rebounds_assists"
        for b in self.board[0]["bookmakers"]:
            b["markets"][1]["key"]=market
        rules=tuple(PairRule(b,market,"test","test","synthetic_scope","synthetic_scope",
            NOW-timedelta(hours=1),NOW+timedelta(hours=1)) for b in ("hardrock","draftkings","fanduel","betmgm"))
        scope=SettlementScope("synthetic_scope",self.policy.rules+rules)
        self.assertEqual(normalize(self.board,self.capture,"test")[0],[])
        rows,_=normalize(self.board,self.capture,"test",prop_markets=[market])
        self.assertEqual(len(rows),4)
        self.assertEqual(normalize_pairs(rows,NOW,"test"),[])
        self.assertEqual(len(normalize_pairs(rows,NOW,"test",prop_markets=[market])),8)
        a=self.run_sgp(prop_markets=[market],verified_settlement=self.policy)
        self.assertEqual(a["tickets"],[])
        self.assertEqual(a["prop_market_coverage"][market]["settlement_approved"],0)
        a=self.run_sgp(prop_markets=[market],verified_settlement=scope)
        self.assertEqual(a["tickets"][0]["joint_status"],"PLAYER_EVIDENCE_HELD")
        self.assertEqual(a["prop_market_coverage"][market],dict(paired=4,settlement_approved=4,fresh=4,candidate_sides=1))
        script=NODE.replace("const receipt=sealAligned(game,roster,m,analysis,started,started+1000);",
          """const r=fill(i=>[6,4,0,3][i]),a=fill(i=>[7,2,0,4][i]);
          analysis.rows.push({...row,market:'rebounds',samples:r},{...row,market:'assists',samples:a},
           {...row,market:'PRA',samples:samples.map((v,i)=>v+r[i]+a[i])});
          const receipt=sealAligned(game,roster,m,analysis,started,started+1000,['player_points_rebounds_assists']);""")
        x=subprocess.run(["node","-e",script],input=json.dumps({"tip":self.tip,"now":NOW.isoformat()}),text=True,capture_output=True,check=True)
        evidence=json.loads(x.stdout)
        a=self.run_sgp(prop_markets=[market],verified_settlement=scope,evidence=[evidence])
        self.assertEqual(a["tickets"][0]["joint_status"],"ALIGNED_RESEARCH_VERIFIED")
        self.assertEqual(a["tickets"][0]["joint"]["all_win_probability"],.25)
        # The archive pilot uses the identical original source and actual
        # aligned Node bridge, with one synthetic metadata-only storage write.
        from scripts.v2_nba_expanded_pilot import run_expanded_pilot
        from scripts.v2_nba_expanded_capture import ExpandedCaptureSession
        from test_v2_nba_expanded_capture import Transport, PROOF, ID
        transport=Transport()
        session=ExpandedCaptureSession(transport,lambda:PROOF,clock=lambda:NOW)
        pilot=run_expanded_pilot(session,self.board,self.capture,ID,verified_settlement=scope,
                                evidence=[evidence],clock=lambda:NOW)
        self.assertEqual(pilot["storage"]["stored_pairs"],4)
        self.assertEqual(pilot["research"]["expanded_archive_status"],"EXACT_EXPANDED_SNAPSHOT_VERIFIED")
        self.assertEqual(pilot["research"]["archived_expanded_pairs"],4)
        self.assertEqual(pilot["research"]["tickets"][0]["joint"]["all_win_probability"],.25)
        self.assertEqual(pilot["research"]["tickets"][0]["joint_status"],"ALIGNED_RESEARCH_VERIFIED")
        self.assertEqual(len(transport.calls),1)
        self.assertEqual(pilot["provider_requests"],0);self.assertFalse(pilot["promotion"]);self.assertEqual(pilot["plays"],[])
        archive=session.verified_receipt()
        # The replacement-slot handoff must preserve the running clock.
        # The archive and the real aligned Node receipt are genuine synthetic
        # test artifacts, not fabricated ticket results.
        from unittest.mock import patch
        from scripts.v2_nba_expanded_slot import ExpandedSlot
        from scripts.v2_nba_expanded_pilot import run_verified_slot_pilot
        slot=ExpandedSlot(session,lambda:{})
        with patch.object(slot,"verified_snapshot",return_value=(self.board,archive)):
            for finish in (NOW,NOW+timedelta(minutes=4),NOW+timedelta(minutes=6)):
                with self.subTest(finish=finish):
                    clock=iter((NOW,NOW,finish))
                    result=run_verified_slot_pilot(slot,verified_settlement=scope,evidence=[evidence],clock=lambda:next(clock))
                    ticket=result["research"]["tickets"][0]
                    self.assertEqual(ticket["joint_status"],"ALIGNED_RESEARCH_VERIFIED" if finish==NOW else "EVALUATION_EXPIRED")
                    if finish!=NOW:self.assertIsNone(ticket["joint"])
                    self.assertEqual(result["provider_requests"],0)
                    self.assertEqual(result["db_requests"],0)
                    self.assertFalse(result["promotion"])
                    self.assertEqual(result["plays"],[])
        self.assertEqual(len(transport.calls),1)
        kw=dict(verified_settlement=scope,prop_markets=[market],expanded_archive=archive,clock=lambda:NOW)
        tampered=deepcopy(self.board);tampered[0]["bookmakers"][0]["markets"][1]["outcomes"][0]["description"]="Changed Name"
        self.assertEqual(run_capture(tampered,self.capture,ID,**kw)["reason"],"EXPANDED_ARCHIVE_UNVERIFIED")
        tampered=deepcopy(self.board);tampered[0]["bookmakers"][0]["markets"][0]["outcomes"][0]["price"]=140
        self.assertEqual(run_capture(tampered,self.capture,ID,**kw)["reason"],"EXPANDED_ARCHIVE_UNVERIFIED")
        self.assertEqual(run_capture(self.board,self.capture,"another-capture",**kw)["reason"],"EXPANDED_ARCHIVE_UNVERIFIED")
        self.assertEqual(run_capture(self.board,self.capture,ID,**{**kw,"prop_markets":["player_points"]})["reason"],"EXPANDED_ARCHIVE_SCOPE_MISMATCH")
        self.assertEqual(run_capture(self.board,self.capture,ID,**{**kw,"expanded_archive":{}})["reason"],"EXPANDED_ARCHIVE_UNVERIFIED")
        for b in self.board[0]["bookmakers"]:
            if b["key"]!="hardrock":
                for o in b["markets"][1]["outcomes"]:o["point"]=16
        self.assertEqual(self.run_sgp(prop_markets=[market],verified_settlement=scope)["tickets"],[])
        self.assertEqual(tuple(MODEL_PROP_MARKETS)[:3],CORE_PROP_MARKETS)
        js=subprocess.run(["node","-e","console.log(JSON.stringify(require('./game_nba_aligned_prop_evidence').MARKETS))"],text=True,capture_output=True,check=True)
        self.assertEqual(json.loads(js.stdout),MODEL_PROP_MARKETS)

    def test_exact_combined_price_is_diagnostic_only(self):
        from dataclasses import replace
        from scripts.v2_parlay_pricing import TicketQuote
        original=self.run_sgp()["tickets"][0]
        quote=TicketQuote(tuple(q.contract for q in original["legs"]),"hardrock",500,NOW)
        self.assertEqual(original["quote_status"],"ACTUAL_TICKET_QUOTE_REQUIRED")
        t=self.run_sgp(ticket_quotes=[quote])["tickets"][0]
        self.assertEqual(t["quote_status"],"ACTUAL_QUOTE_DIAGNOSTIC_ONLY")
        self.assertAlmostEqual(t["diagnostics"]["break_even"],1/6)
        self.assertIsNone(t["diagnostics"]["expected_return"])
        self.assertNotIn("all_win_return_assuming_other_outcomes_lose",t["diagnostics"])
        for quotes in ([quote,quote],[replace(quote,book="draftkings")],
                       [replace(quote,observed=NOW-timedelta(minutes=3))],[replace(quote,price=500.5)]):
            t=self.run_sgp(ticket_quotes=quotes)["tickets"][0]
            self.assertEqual(t["quote_status"],"INVALID_OR_AMBIGUOUS_COMBINED_QUOTE")
            self.assertIsNone(t["diagnostics"])


    def test_verified_slot_research_includes_core_and_expanded_markets(self):
        from unittest.mock import patch
        from scripts.v2_nba_expanded_pilot import run_verified_slot_pilot
        from scripts.v2_nba_expanded_slot import ExpandedSlot
        from scripts.v2_nba_expanded_capture import ExpandedCaptureSession
        from scripts.v2_nba_research_pipeline import run_capture
        from scripts.v2_nba_prop_markets import SUPPORTED_PROP_MARKETS
        from test_v2_nba_expanded_capture import Transport,PROOF,ID
        expanded="player_points_rebounds_assists"
        for b in self.board[0]["bookmakers"]:
            market=deepcopy(b["markets"][1]);market["key"]=expanded
            b["markets"].append(market)
        scope=SettlementScope(self.policy.rule_id,self.policy.rules+tuple(
            PairRule(b["key"],expanded,"test","test",self.policy.rule_id,self.policy.rule_id,
                     NOW-timedelta(hours=1),NOW+timedelta(hours=1)) for b in self.board[0]["bookmakers"]))
        script=NODE.replace("const receipt=sealAligned(game,roster,m,analysis,started,started+1000);",
          """const r=fill(i=>[6,4,0,3][i]),a=fill(i=>[7,2,0,4][i]);
          analysis.rows.push({...row,market:'rebounds',samples:r},{...row,market:'assists',samples:a},
           {...row,market:'PRA',samples:samples.map((v,i)=>v+r[i]+a[i])});
          const receipt=sealAligned(game,roster,m,analysis,started,started+1000,['player_points','player_points_rebounds_assists']);""")
        x=subprocess.run(["node","-e",script],input=json.dumps({"tip":self.tip,"now":NOW.isoformat()}),text=True,capture_output=True,check=True)
        evidence=json.loads(x.stdout)
        transport=Transport();session=ExpandedCaptureSession(transport,lambda:PROOF,clock=lambda:NOW)
        self.assertEqual(session.publish(self.board,self.capture,ID)["stored_pairs"],4)
        archive=session.verified_receipt();slot=ExpandedSlot(session,lambda:{})
        with patch.object(slot,"verified_snapshot",return_value=(self.board,archive)):
            result=run_verified_slot_pilot(slot,verified_settlement=scope,evidence=[evidence],clock=lambda:NOW)
        research=result["research"]
        coverage=research["prop_market_coverage"]
        self.assertEqual(set(coverage),set(SUPPORTED_PROP_MARKETS))
        for market in ("player_points",expanded):
            self.assertEqual(coverage[market],dict(paired=4,settlement_approved=4,fresh=4,candidate_sides=1))
        self.assertEqual(research["archived_expanded_pairs"],4)
        self.assertEqual(research["eligible_combinations"],2)
        self.assertEqual(len(research["tickets"]),2)
        for t in research["tickets"]:
            self.assertEqual(t["joint_status"],"ALIGNED_RESEARCH_VERIFIED")
            self.assertEqual(sum(q.contract.market.startswith("player_") for q in t["legs"]),1)
        players={q.contract.market for t in research["tickets"] for q in t["legs"] if q.contract.market.startswith("player_")}
        self.assertEqual(players,{"player_points",expanded})
        private=research["private_feed"]
        self.assertEqual({r["market"] for r in private["candidates"]},{"h2h","player_points",expanded})
        self.assertEqual(len(private["tickets"]),2)
        self.assertEqual(private["plays"],[]);self.assertFalse(private["promotion"])
        public=json.dumps(result["dashboard_report"])
        for forbidden in ("Alpha Player","american_price","private_feed","all_win_probability","synthetic-board"):
            self.assertNotIn(forbidden,public)
        self.assertEqual(result["provider_requests"],0)
        self.assertEqual(result["db_requests"],0)
        self.assertEqual(len(transport.calls),1)
        self.assertFalse(result["promotion"]);self.assertEqual(result["plays"],[])
        # Actual verified source, aligned Node simulation, exact report, and
        # one scalar RPC acknowledgement through the new publication boundary.
        from scripts.v2_nba_private_feed_publish import PrivateResearchPublisher
        from test_v2_nba_private_feed_publish import Transport as FeedTransport,SCHEMA,OWNER
        sink=FeedTransport()
        publisher=PrivateResearchPublisher(sink,lambda:(PROOF,SCHEMA,NOW),OWNER,
            PROOF["proof_head_sha"],clock=lambda:NOW)
        with patch.object(slot,"verified_snapshot",return_value=(self.board,archive)):
            sent=publisher.publish_slot(slot,verified_settlement=scope,evidence=[evidence])
        self.assertEqual(sent["status"],"PRIVATE_FEED_PUBLISHED")
        self.assertEqual((sent["candidates"],sent["tickets"],sent["db_requests"],sent["provider_requests"]),(3,2,1,0))
        self.assertEqual(sink.calls[0]["p_feed"],private)
        self.assertEqual(sink.calls[0]["p_generation"],self.capture.isoformat())
        self.assertNotIn("Alpha Player",json.dumps(sent))
        self.assertNotIn(OWNER,json.dumps(sent))
        self.assertEqual(len(transport.calls),1)
        tampered=deepcopy(self.board)
        tampered[0]["bookmakers"][0]["markets"][1]["outcomes"][0]["price"]=125
        held=run_capture(tampered,self.capture,ID,verified_settlement=scope,
            prop_markets=SUPPORTED_PROP_MARKETS,expanded_archive=archive,clock=lambda:NOW)
        self.assertEqual(held["reason"],"EXPANDED_ARCHIVE_UNVERIFIED")

    def test_both_ticket_families_share_one_bounded_private_feed(self):
        self.second_game(props=False,spreads=True)
        frozen=self.frozen()
        opts=dict(include_game_tickets=True,include_private_feed=True,game_receipt=frozen["receipt"],
                  game_publication=frozen["publication"],kind="SGP",legs=2,max_tickets=2)
        out=self.mixed(**opts)
        self.assertEqual(out["eligible_game_combinations"],1)
        self.assertEqual(out["eligible_player_combinations"],1)
        self.assertEqual(len(out["tickets"]),2)
        f=out["private_feed"]
        self.assertEqual({t["joint_status"] for t in f["tickets"]},
                         {"ALIGNED_RESEARCH_VERIFIED","JOINT_RESEARCH_VERIFIED"})
        self.assertEqual({t["all_win_probability"] for t in f["tickets"]},{.25,.6})
        self.assertEqual(f["plays"],[]);self.assertFalse(f["promotion"])

    def test_all_formats_and_families_share_one_capture_and_evidence_batch(self):
        from unittest.mock import patch
        from scripts import v2_nba_prop_parlay_pipeline as pipeline
        from scripts.v2_nba_private_feed_publish import projection
        self.second_game(props=False,spreads=True)
        frozen=self.frozen()
        opts=dict(include_game_tickets=True,include_private_feed=True,game_receipt=frozen["receipt"],
                  game_publication=frozen["publication"],kind="ALL",legs=2,max_tickets=6)
        with patch.object(pipeline,"run_capture",wraps=pipeline.run_capture) as cap, \
             patch.object(pipeline,"_evaluate_groups",wraps=pipeline._evaluate_groups) as group:
            out=self.mixed(**opts)
        self.assertEqual(cap.call_count,1);self.assertEqual(group.call_count,1)
        self.assertEqual(len(out["tickets"]),6)
        self.assertEqual({(t["kind"],any(q.contract.market.startswith("player_") for q in t["legs"]))
                          for t in out["tickets"]},
                         {(k,p) for k in ("SGP","MULTI_GAME","MIXED") for p in (True,False)})
        f=out["private_feed"]
        self.assertEqual(len(f["tickets"]),6)
        self.assertEqual({t["kind"] for t in f["tickets"]},{"SGP","MULTI_GAME","MIXED"})
        self.assertTrue(all(t["all_win_probability"] is None for t in f["tickets"] if t["kind"]!="SGP"))
        self.assertEqual(projection(f,self.capture,NOW),f)
        self.assertEqual(f["plays"],[]);self.assertFalse(f["promotion"])
        with self.assertRaises(ValueError):self.mixed(kind="ALL",legs=4)
