import datetime as dt
import unittest
from copy import deepcopy
from scripts.v2_nba_binding_persistence import persist,prepare,TABLE
NOW=dt.datetime.now(dt.timezone.utc)
iso=lambda x:x.isoformat()
F=NOW-dt.timedelta(minutes=2)
TIP=NOW+dt.timedelta(hours=1)
RECEIPT={"digest":"a"*64,"records":[{"key":"frozen-key","grade":None,"engine_version":"engine","model_version":"model","game_id":"game",
         "captured_at":iso(F),"starts_at":iso(TIP),"forecast":{"margin":3},"nba_score_distribution":{"digest":"b"*64}}]}
ENTRY={"entry_key":"c"*64,"sport":"NBA","cohort":"scheduled_primary","game_id":"game","forecast_ref":"frozen-key","model_version":"model",
    "provider_event_id":"event","market":"spreads","forecast_at":iso(F),"forecast_start":iso(TIP),"tipoff":iso(TIP),
    "board_fetched_at":iso(NOW-dt.timedelta(seconds=5)),"observed_at":iso(NOW-dt.timedelta(seconds=10)),"last_observed_at":iso(NOW-dt.timedelta(seconds=8)),
    "recorded_at":iso(NOW),"model_value":3,"market_value":4.5,"first_line":-4.5,"second_line":4.5,"first_price":-110,"second_price":-110}

class Store:
    def __init__(self,prior=None):self.rows={} if prior is None else deepcopy(prior);self.calls=[]
    def _request(self,path,data=None,**kwargs):
        self.calls.append((path,data,kwargs))
        if data is not None:
            result=[]
            for row in data:
                if row["forecast_id"] in self.rows:continue
                self.rows[row["forecast_id"]]=deepcopy(row)
                result.append({k:row[k] for k in ("forecast_id","entry_key","binding_digest")})
            return result
        return [{k:q[k] for k in ("forecast_id","entry_key","binding_digest")} for q in self.rows.values()]

class PrivatePersistenceTests(unittest.TestCase):
    def test_insert_and_idempotent_retry(self):
        s=Store();out=persist(s,RECEIPT,[ENTRY],NOW)
        self.assertEqual(out["inserted"],1);self.assertEqual(out["db_reads"],0)
        self.assertEqual(s.calls[0][2],{"ignore_duplicates":True})
        self.assertTrue(s.calls[0][0].startswith(TABLE+"?"));self.assertNotIn("prop_shop_game_forward_markets",s.calls[0][0])
        before=deepcopy(s.rows)
        retry={**ENTRY,"recorded_at":iso(NOW+dt.timedelta(seconds=1))}
        out=persist(s,RECEIPT,[retry],NOW+dt.timedelta(seconds=1))
        self.assertEqual(out["identical_existing"],1);self.assertEqual(out["inserted"],0)
        self.assertEqual(s.rows,before)
        self.assertNotIn("first_price",out)
    def test_conflict_does_not_overwrite(self):
        s=Store();persist(s,RECEIPT,[ENTRY],NOW);before=deepcopy(s.rows)
        out=persist(s,RECEIPT,[{**ENTRY,"first_price":-115}],NOW)
        self.assertEqual(out["conflicting_existing"],1);self.assertEqual(s.rows,before)
    def test_closed_or_mismatched_or_duplicate_never_writes(self):
        for entries,now in [([ENTRY],TIP),([ENTRY],NOW+dt.timedelta(seconds=61)),([{**ENTRY,"forecast_ref":"other"}],NOW),
                            ([{**ENTRY,"second_line":5}],NOW),([ENTRY,ENTRY],NOW)]:
            s=Store()
            with self.assertRaises(ValueError):persist(s,RECEIPT,entries,now)
            self.assertEqual(s.calls,[])
    def test_empty_never_writes(self):
        s=Store();self.assertEqual(persist(s,RECEIPT,[],NOW)["db_writes"],0);self.assertEqual(s.calls,[])
    def test_missing_ack_is_uncertain(self):
        class Missing(Store):
            def _request(self,*a,**k):return []
        with self.assertRaisesRegex(ValueError,"acknowledgment incomplete"):persist(Missing(),RECEIPT,[ENTRY],NOW)
    def test_exact_receipt_and_distribution_identity(self):
        row=prepare(RECEIPT,[ENTRY],NOW)[0]
        self.assertEqual(row["receipt_digest"],"a"*64);self.assertEqual(row["forecast_digest"],"b"*64)
        self.assertFalse(row["settlement_verified"]);self.assertFalse(row["promotion"])
    def test_real_node_binding_into_private_storage_boundary(self):
        import subprocess, json
        from scripts.v2_nba_board_binding import run
        js="""
const {capture}=require('./game_simulator_learning'),{privateFree,seal}=require('./game_nba_slate_receipt');
const [at,tip]=process.argv.slice(1),t=Date.parse(at),clock=Date.now;
const scoreBins={joint:{'115,105':60000,'100,105':40000},margin:{10:60000,'-5':40000},total:{220:60000,205:40000},homePoints:{115:60000,100:40000},awayPoints:{105:100000}};
const api={simulate(){return {runCount:100000,detailedGameCount:100000,audit:{passed:true},projection:{home:109,away:105},simulated:{home:109,away:105,homeWin:.6,awayWin:.4,tie:0,margin:{p10:-5,p90:10},total:{p10:205,p90:220}},scoreBins};}};
let r;try{Date.now=()=>t;r=privateFree(capture([],{sport:'NBA',mode:'ui-strength',game_id:'fixture',starts_at:tip,model:{home:'Home',away:'Away',possessionModel:{version:'synthetic'}}},'synthetic',t,api));}finally{Date.now=clock;}
const receipt=seal({input_commit:'a'.repeat(40),engine_commit:'b'.repeat(40),started_at:at},[{game_id:r.game_id,starts_at:r.starts_at,home_team:r.home_team,away_team:r.away_team,status:'CAPTURED'}],[r],at);
process.stdout.write(JSON.stringify(receipt));
"""
        result=subprocess.run(["node","-e",js,iso(F),iso(TIP)],capture_output=True,text=True,check=True)
        receipt=json.loads(result.stdout)
        manifest={"sport":"basketball_nba","fetched_at":iso(NOW-dt.timedelta(seconds=5)),"quote_count":2}
        def quote(side,line):
            return {"provider_event_id":"provider","home":"Home","away":"Away","commence_time":iso(TIP),"market":"spreads",
                 "provider_market":"spreads","line_type":"main","player_name":None,"threshold":None,"side":side,"line":line,
                 "american_odds":-110,"observed_at":iso(NOW-dt.timedelta(seconds=10))}
        chunk={**manifest,"provider_event_id":"provider","chunk_index":0,"markets":[quote("Home",-4.5),quote("Away",4.5)]}
        class BoardStore(Store):
            def _request(self,path,data=None,**kwargs):
                if path.startswith("prop_shop_odds_board_manifest?"):return [manifest]
                if path.startswith("prop_shop_odds_board_chunks?"):return [chunk]
                return super()._request(path,data,**kwargs)
        s=BoardStore()
        report=run(s,receipt,lambda:NOW,persist_enabled=True)
        self.assertEqual(report["status"],"RESEARCH_BINDINGS_PERSISTED")
        self.assertEqual(report["persistence"]["inserted"],1)
        self.assertEqual(report["db_writes"],1)
        self.assertEqual(report["provider_requests"],0)
        self.assertNotIn("first_price",json.dumps(report))
        self.assertEqual(len(s.rows),1)
        readonly=BoardStore()
        report=run(readonly,receipt,lambda:NOW)
        self.assertEqual(report["status"],"RESEARCH_BINDINGS_VALIDATED_IN_MEMORY")
        self.assertEqual(readonly.rows,{})
        # Real sealed Node receipt to persisted evidence and post-tip readback.
        from scripts.v2_nba_binding_reconcile import run as reconcile
        saved_row={**next(iter(s.rows.values())),"stored_at":iso(NOW+dt.timedelta(seconds=1))}
        class Readback:
            def __init__(self):self.calls=0
            def _request(self,path):
                self.calls+=1
                self_query=path.startswith(TABLE+"?")
                if not self_query:raise AssertionError("Unexpected table")
                return [saved_row]
        reader=Readback()
        audited=reconcile(reader,receipt,TIP+dt.timedelta(hours=3))
        self.assertEqual(audited["status"],"STORED_BINDINGS_VERIFIED_SETTLEMENT_HELD")
        self.assertEqual(audited["verified"],1);self.assertEqual(reader.calls,1)
        self.assertFalse(audited["settlement_verified"]);self.assertFalse(audited["promotion"])
