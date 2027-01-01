"""Synthetic private board through real aligned Node bridge; no network."""
from copy import deepcopy
from datetime import datetime, timezone, timedelta
import json
import subprocess
import unittest
from scripts.v2_nba_prop_parlay_pipeline import run_prop_sgps, validate_joint
from scripts.v2_settlement_scope import PairRule, SettlementScope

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
    def test_board_to_aligned_ticket(self):
        x=self.run_sgp()
        self.assertEqual(x["eligible_combinations"],1)
        t=x["tickets"][0]
        self.assertEqual(t["joint_status"],"ALIGNED_RESEARCH_VERIFIED")
        self.assertEqual(t["joint"]["all_win_probability"],.25)
        self.assertTrue(any("no_action" in b["outcomes"] for b in t["joint"]["outcome_counts"]))
        self.assertIsNone(t["diagnostics"]);self.assertEqual(x["plays"],[]);self.assertFalse(x["promotion"])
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

