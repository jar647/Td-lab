import unittest
from contextlib import contextmanager,redirect_stdout
from io import StringIO
from unittest.mock import patch
from copy import deepcopy
from datetime import timedelta
from scripts.v2_nba_expanded_slot import ExpandedSlot,QUERY,PATH
from scripts.v2_nba_expanded_capture import ExpandedCaptureSession,bind_archive
from scripts.nba_crossbook_forward import capture_due_slot
from scripts.propline_provider import ProviderUnavailable
from scripts.propline_store import StoreUnavailable
from test_v2_nba_release_readiness import NOW,SHA,RUN,JOBS,REST,EXP,ALIGN,TABLES,metadata

def evidence():
    return {"readiness_inputs":dict(release_sha=SHA,ci_run=RUN,ci_jobs=JOBS,rest_proof=REST,
        expanded_schema=EXP,aligned_schema=ALIGN,table_probe=TABLES,metadata=metadata()),
        "provider_entitlement":{"source":"provider_support","verified_at":NOW.isoformat(),
            "expires_at":(NOW+timedelta(hours=1)).isoformat(),"path":PATH,"query":deepcopy(QUERY),
            "entitled":True,"core_units":1,"expanded_units":1}}

class API:
    def __init__(self,board,delta=1,fail=False):
        self.calls=0;self.retries=0;self.call_cap=2;self.renew=lambda:None
        self.board=board;self.delta=delta;self.fail=fail;self.request=None
        self.quota={}
    def get(self,path,**query):
        self.calls+=1;self.request=(path,query)
        if self.fail:raise ProviderUnavailable("test failure")
        self.quota={**metadata()["manifests"][0]["quota"],"used":500+self.delta,"remaining":4500-self.delta}
        return self.board

class Store:
    def __init__(self,bad=False):
        self.rows=[];self.expanded=None;self.writes=0;self.bad=bad
    def _request(self,path,data=None):
        if data is not None:
            self.rows=data;self.writes+=1
        return [{"capture_id":r["capture_id"]} for r in self.rows]
    def bounded_request(self,path,data,*,limit):
        self.expanded=data[0];self.writes+=1
        return [] if self.bad else [{**{k:v for k,v in self.expanded.items() if k!="payload"},"stored_at":NOW.isoformat()}]

class ExpandedSlotTests(unittest.TestCase):
    def setUp(self):
        self.ev=evidence()
        seen=(NOW-timedelta(seconds=10)).isoformat()
        self.tip=(NOW+timedelta(hours=2)).isoformat()
        def market(m):
            if m in ("h2h","spreads","totals"):
                sides=("Over","Under") if m=="totals" else ("Home","Away")
                points=(None,None) if m=="h2h" else (-3.5,3.5) if m=="spreads" else (220.5,220.5)
                return {"key":m,"last_update":seen,"line_type":"main","outcomes":[
                    {"name":side,"price":-110,"last_seen_at":seen,**({"point":point} if point is not None else {})}
                    for side,point in zip(sides,points)]}
            return {"key":m,"last_update":seen,"line_type":"main","outcomes":[
                {"name":s,"point":5.5,"price":-110,"player_id":"nba:100",
                 "last_seen_at":seen} for s in ("Over","Under")]}
        self.board=[{"sport_key":"basketball_nba","id":"100","commence_time":self.tip,"home_team":"Home","away_team":"Away",
                     "bookmakers":[{"key":book,"markets":[market(m) for m in QUERY["markets"].split(",")]}
                                   for book in ("hardrock","draftkings","fanduel","betmgm")]}]
        self.store=Store()
        self.api=API(self.board)
        self.work={"bytes":0,"capture_count_today":0}
    def slot(self):
        session=ExpandedCaptureSession(self.store,lambda:{**REST,"expanded_schema_verified":True},clock=lambda:NOW)
        return ExpandedSlot(session,lambda:self.ev)
    def run_slot(self,slot=None,**kwargs):
        return capture_due_slot(self.store,self.api,lambda:NOW,self.work,[self.tip],
                                expanded_slot=slot or self.slot(),**kwargs)
    def test_one_call_same_receipt_and_private_handoff(self):
        s=self.slot();r=self.run_slot(s)
        self.assertEqual(r["status"],"PRIVATE_CAPTURE_VERIFIED")
        self.assertTrue(r["stop_provider"])
        self.assertEqual(self.api.request,(PATH,QUERY));self.assertEqual(self.api.calls,1)
        self.assertEqual(self.api.request[1]["line_type"],"main")
        self.assertEqual(len(self.api.request[1]["markets"].split(",")),14)
        self.assertTrue({"h2h","spreads","totals"}<=set(self.api.request[1]["markets"].split(",")))
        self.assertEqual(len(self.store.rows),12);self.assertEqual(r["expanded"]["stored_pairs"],32)
        self.assertEqual(self.store.writes,2)
        board,receipt=s.verified_snapshot()
        self.assertTrue(all(x["capture_id"]==receipt["capture_id"] for x in self.store.rows))
        self.assertEqual(len(bind_archive(board,NOW,receipt["capture_id"],receipt,NOW)),32)
        self.assertNotIn("nba:100",str(r));self.assertNotIn("-110",str(r))
        self.assertEqual(self.run_slot(s)["status"],"EXPANDED_SLOT_HELD")
        self.assertEqual(self.api.calls,1)
    def test_due_only_no_force(self):
        self.work["capture_count_today"]=24
        self.assertEqual(self.run_slot(),"NOT_DUE")
        self.work["capture_count_today"]=0
        self.assertEqual(self.run_slot(force=True)["status"],"EXPANDED_FORCE_HELD")
        self.assertEqual(self.api.calls,0)
    def test_missing_or_costly_entitlement_does_not_fetch(self):
        for change in ({"entitled":False},{"expanded_units":2},{"query":{}},{"query":{**QUERY,"markets":",".join(m for m in QUERY["markets"].split(",") if m not in ("h2h","spreads","totals"))}},
                       {"expires_at":NOW.isoformat()},{"source":"assumption"}):
            self.ev=evidence();self.ev["provider_entitlement"].update(change)
            self.assertEqual(self.run_slot()["status"],"EXPANDED_SLOT_HELD")
        self.ev=evidence();self.ev["readiness_inputs"]["metadata"]={}
        self.assertEqual(self.run_slot()["status"],"EXPANDED_SLOT_HELD")
        self.assertEqual(self.api.calls,0)
    def test_prior_spend_or_retries_held(self):
        self.api.retries=1
        self.assertEqual(self.run_slot()["status"],"EXPANDED_SLOT_HELD")
        self.api.retries=0;self.api.calls=1
        self.assertEqual(self.run_slot()["status"],"EXPANDED_SLOT_HELD")
        self.assertIsNone(self.api.request)
    def test_quota_mismatch_preserves_core(self):
        self.api.delta=2;s=self.slot();r=self.run_slot(s)
        self.assertEqual(r["status"],"CORE_VERIFIED_EXPANDED_QUOTA_HELD")
        self.assertTrue(r["stop_provider"]);self.assertEqual(self.api.calls,1)
        self.assertEqual(self.store.writes,1)
        with self.assertRaises(StoreUnavailable):s.verified_snapshot()
    def test_failed_write_preserves_core(self):
        self.store.bad=True;s=self.slot();r=self.run_slot(s)
        self.assertEqual(r["status"],"CORE_VERIFIED_EXPANDED_STORAGE_HELD")
        self.assertEqual(self.api.calls,1);self.assertEqual(self.store.writes,2)
        with self.assertRaises(StoreUnavailable):s.verified_snapshot()
    def test_provider_error_never_retries(self):
        self.api.fail=True;r=self.run_slot()
        self.assertEqual(r["status"],"EXPANDED_PROVIDER_UNAVAILABLE")
        self.assertEqual(self.api.calls,1);self.assertEqual(self.store.writes,0)
    def test_default_capture_stays_core(self):
        r=capture_due_slot(self.store,self.api,lambda:NOW,self.work,[self.tip])
        self.assertEqual(r["status"],"PRIVATE_CAPTURE_VERIFIED")
        self.assertEqual(set(self.api.request[1]["markets"].split(",")),
                         {"player_points","player_rebounds","player_assists"})
        self.assertEqual(self.api.calls,1);self.assertEqual(self.store.writes,1)

    def test_verified_slot_research_no_second_write_or_pull(self):
        from scripts.v2_nba_expanded_pilot import run_verified_slot_pilot
        s=self.slot()
        with self.assertRaises(StoreUnavailable):
            run_verified_slot_pilot(s,verified_settlement=[],evidence=[],clock=lambda:NOW)
        self.assertEqual(self.run_slot(s)["status"],"PRIVATE_CAPTURE_VERIFIED")
        original,receipt=s.verified_snapshot()
        with patch("scripts.v2_nba_expanded_pilot.run_prop_parlays",return_value={"status":"RESEARCH_ONLY","plays":[]}) as research:
            result=run_verified_slot_pilot(s,verified_settlement=[],evidence=[],clock=lambda:NOW)
            args,kwargs=research.call_args
            self.assertEqual(args,(original,NOW,receipt["capture_id"]))
            self.assertEqual(kwargs["expanded_archive"],receipt)
            self.assertEqual(result["provider_requests"],0)
            self.assertEqual(result["db_requests"],0)
            self.assertEqual(len(result["coverage"]["markets"]),14)
            self.assertEqual(result["dashboard_report"]["state"],"COVERAGE_RECORDED")
            self.assertEqual(len(result["dashboard_report"]["markets"]),14)
            self.assertNotIn("nba:100",str(result["dashboard_report"]))
            self.assertTrue(all(m["synchronized_contracts"]==1 for m in result["coverage"]["markets"].values()))
            self.assertEqual(result["plays"],[])
            self.assertFalse(result["promotion"])
        self.assertEqual(self.api.calls,1);self.assertEqual(self.store.writes,2)
        with self.assertRaises(ValueError):
            run_verified_slot_pilot(s,verified_settlement=[],evidence=[],clock=lambda:NOW+timedelta(minutes=6))

    def test_coverage_distinguishes_missing_stale_and_unsynchronized_peers(self):
        from scripts.v2_nba_slot_coverage import coverage
        books=self.board[0]["bookmakers"]
        # One same-line peer missing on PRA; alternate selections cannot pad coverage.
        pra="player_points_rebounds_assists"
        for market in books[3]["markets"]:
            if market["key"]==pra:
                market["line_type"]="alternate"
                for o in market["outcomes"]:o["line_type"]="alternate"
            if market["key"]=="player_assists":
                seen=(NOW-timedelta(minutes=4)).isoformat()
                market["last_update"]=seen
                for o in market["outcomes"]:o["last_seen_at"]=seen
            if market["key"]=="player_steals":
                seen=(NOW-timedelta(minutes=7)).isoformat()
                market["last_update"]=seen
                for o in market["outcomes"]:o["last_seen_at"]=seen
        # Different exact line cannot be counted as a peer for the target.
        for m in books[2]["markets"]:
            if m["key"]=="player_points":
                for o in m["outcomes"]:o["point"]=6.5
        s=self.slot();self.assertEqual(self.run_slot(s)["status"],"PRIVATE_CAPTURE_VERIFIED")
        board,receipt=s.verified_snapshot()
        report=coverage(board,receipt,NOW);m=report["markets"]
        self.assertEqual(m[pra]["insufficient_peers"],1)
        self.assertEqual(m["player_assists"]["exact_three_peer_contracts"],1)
        self.assertEqual(m["player_assists"]["incompatible_or_ambiguous"],1)
        self.assertEqual(m["player_steals"]["fresh_pairs"],3)
        self.assertEqual(m["player_points"]["insufficient_peers"],1)
        self.assertEqual(m["player_blocks"]["synchronized_contracts"],1)
        self.assertNotIn("nba:100",str(report));self.assertNotIn("-110",str(report))
        self.assertFalse(report["settlement_verified"]);self.assertFalse(report["promotion"])
        self.assertEqual(self.api.calls,1);self.assertEqual(self.store.writes,2)

    def test_game_coverage_exact_lines_stale_and_missing_peers(self):
        from scripts.v2_nba_slot_coverage import coverage
        books=self.board[0]["bookmakers"]
        # Different spread from one peer, stale total from another, suspended
        # moneyline outcome from a third. No alternate market can fill gaps.
        for m in books[1]["markets"]:
            if m["key"]=="spreads":
                for o,line in zip(m["outcomes"],(-4.5,4.5)):o["point"]=line
        for m in books[2]["markets"]:
            if m["key"]=="totals":
                seen=(NOW-timedelta(minutes=6)).isoformat();m["last_update"]=seen
                for o in m["outcomes"]:o["last_seen_at"]=seen
        for m in books[3]["markets"]:
            if m["key"]=="h2h":m["outcomes"][1]["suspended_at"]=NOW.isoformat()
        s=self.slot();self.assertEqual(self.run_slot(s)["status"],"PRIVATE_CAPTURE_VERIFIED")
        board,receipt=s.verified_snapshot();r=coverage(board,receipt,NOW)
        for m,n in (("spreads",4),("h2h",3),("totals",3)):
            self.assertEqual(r["markets"][m]["fresh_pairs"],n)
            self.assertEqual(r["markets"][m]["hardrock_contracts"],1)
            self.assertEqual(r["markets"][m]["insufficient_peers"],1)
            self.assertEqual(r["markets"][m]["synchronized_contracts"],0)
        self.assertEqual(r["markets"]["player_points"]["synchronized_contracts"],1)
        self.assertFalse(r["settlement_verified"])
        self.assertEqual(self.api.calls,1);self.assertEqual(self.store.writes,2)

    def test_coverage_holds_two_equally_large_time_windows(self):
        from scripts.v2_nba_slot_coverage import coverage
        books=self.board[0]["bookmakers"]
        # Keep Hard Rock in the middle and have two peers at the middle, one
        # earlier and one later. Both three-peer subsets fit but not all four.
        books.append(deepcopy(books[3]))
        books[-1]["key"]="pinnacle"
        for book in books:
            for market in book["markets"]:
                seconds={"hardrock":100,"fanduel":100,"betmgm":100,"draftkings":190,"pinnacle":10}[book["key"]]
                seen=(NOW-timedelta(seconds=seconds)).isoformat()
                market["last_update"]=seen
                for o in market["outcomes"]:o["last_seen_at"]=seen
        s=self.slot()
        self.assertEqual(self.run_slot(s)["status"],"PRIVATE_CAPTURE_VERIFIED")
        b,r=s.verified_snapshot()
        out=coverage(b,r,NOW)["markets"]
        self.assertTrue(all(x["exact_three_peer_contracts"]==1 and
                            x["incompatible_or_ambiguous"]==1 and
                            x["synchronized_contracts"]==0 for x in out.values()))

    def runner(self,work=None,meta=None,**kwargs):
        from scripts.nba_crossbook_forward import main
        work={"bytes":0,"capture_count_today":0,"grade_target":{"event_id":"999"},
              "grade_attempts_today":0,**(work or {})}
        md=deepcopy(meta if meta is not None else metadata())
        for row in md["manifests"]:
            row["event_starts"]=[self.tip]
        store=self.store
        store.runner_calls=[]
        original=store._request
        @contextmanager
        def lease(seconds):
            self.assertEqual(seconds,240)
            store.runner_calls.append("lease_acquire")
            try:yield lambda:None
            finally:store.runner_calls.append("lease_release")
        def fetch_metadata():
            store.runner_calls.append("metadata")
            return ({r["sport"]:r for r in md["manifests"]},{r["sport"]:r for r in md["refresh_states"]})
        def request(path,data=None):
            store.runner_calls.append(path)
            if path=="rpc/prop_shop_nba_crossbook_work":return work
            if path=="rpc/prop_shop_nba_crossbook_freeze":return 1
            if path=="rpc/prop_shop_nba_crossbook_report":return {"aggregate":True}
            return original(path,data)
        def api_factory(key,cap,*,renew,retries):
            self.assertEqual(retries,0)
            self.api.call_cap=cap
            return self.api
        slot=kwargs.pop("slot",self.slot())
        with patch.object(store,"writer_lease",lease,create=True),patch.object(store,"metadata",fetch_metadata,create=True),patch.object(store,"_request",request),patch("scripts.propline_store.PrivateStore",return_value=store),patch("scripts.propline_history.HistoryAPI",side_effect=api_factory),patch("scripts.nba_crossbook_forward.grade",return_value={"status":"GRADED"}) as grading,patch("sys.argv",["nba_crossbook_forward",*kwargs.get("args",[])]),redirect_stdout(StringIO()):
            result=main(expanded_slot=slot,private_research=kwargs.get('private_research'),clock=lambda:NOW)
        return result,grading.call_count

    def test_runner_success_never_grades_or_reads_report(self):
        result,graded=self.runner()
        self.assertEqual(result["capture"]["status"],"PRIVATE_CAPTURE_VERIFIED")
        self.assertEqual(result["provider_requests"],1)
        self.assertEqual(self.api.call_cap,1)
        self.assertEqual(graded,0)
        self.assertEqual(result["new_frozen_hypotheses"],1)
        self.assertNotIn("rpc/prop_shop_nba_crossbook_report",self.store.runner_calls)
        self.assertEqual(self.store.runner_calls.count("metadata"),1)
        self.assertEqual(self.store.runner_calls[-1],"lease_release")

    def test_runner_not_due_never_grades_or_pulls(self):
        result,graded=self.runner(work={"capture_count_today":24})
        self.assertEqual(result["capture"],"NOT_DUE")
        self.assertEqual((result["provider_requests"],graded),(0,0))
        self.assertNotIn("rpc/prop_shop_nba_crossbook_freeze",self.store.runner_calls)
        self.assertNotIn("rpc/prop_shop_nba_crossbook_report",self.store.runner_calls)

    def test_runner_uses_locked_quota_and_not_stale_supplied_snapshot(self):
        md=metadata()
        md["manifests"][0]["fetched_at"]=(NOW-timedelta(minutes=6)).isoformat()
        result,graded=self.runner(meta=md)
        self.assertEqual(result["capture"]["status"],"EXPANDED_SLOT_HELD")
        self.assertEqual((result["provider_requests"],graded),(0,0))
        self.assertEqual(self.store.writes,0)
    
    def test_runner_accounts_using_current_locked_quota(self):
        md=metadata()
        md["manifests"][0]["quota"].update(used=499,remaining=4501)
        # The fake provider returns 501 used, two units above the locked
        # baseline, though it matches the older operator snapshot by one.
        result,graded=self.runner(meta=md)
        self.assertEqual(result["capture"]["status"],"CORE_VERIFIED_EXPANDED_QUOTA_HELD")
        self.assertEqual((result["provider_requests"],graded),(1,0))
        self.assertEqual(self.store.writes,1)
    
    def test_runner_default_core_keeps_existing_grading_and_report(self):
        result,graded=self.runner(slot=None)
        self.assertEqual(result["capture"]["status"],"PRIVATE_CAPTURE_VERIFIED")
        self.assertEqual(self.api.call_cap,2)
        self.assertEqual(graded,1)
        self.assertIn("report",result)


    def private_run(self,*,scope=None,rest=None,schema=None,ack=True,release_sha=SHA):
        from scripts.v2_nba_private_feed_publish import PrivateResearchPublisher,PrivateResearchRun
        from test_v2_nba_private_feed_publish import Transport,SCHEMA,OWNER
        slot=self.slot()
        store=self.store
        class Sink(Transport):
            def publish_projection(self,payload):
                # Simulation + feed publication must not hold the shared odds
                # writer lease. Only the narrow projection crosses this boundary.
                if store.runner_calls[-1]!="lease_release":
                    raise AssertionError("Publication ran under shared writer lease")
                return super().publish_projection(payload)
        sink=Sink(ack)
        publisher=PrivateResearchPublisher(sink,lambda:(REST if rest is None else rest,
            SCHEMA if schema is None else schema,NOW),OWNER,release_sha,clock=lambda:NOW)
        config=PrivateResearchRun(slot,publisher,verified_settlement=scope,evidence=[])
        return config,sink

    def test_runner_private_end_to_end_single_due_capture_one_publication(self):
        import json
        from scripts.v2_settlement_scope import PairRule,SettlementScope
        # Real normalization and exact cross-book calculation inside the same
        # normal due-slot runner, not a mocked result or invented probability.
        event=self.board[0];event.update(home_team="Home",away_team="Away")
        for book in event["bookmakers"]:
            prices=(120,-140) if book["key"]=="hardrock" else (-160,140)
            for market in book["markets"]:
                for outcome,price in zip(market["outcomes"],prices):
                    outcome.update(description="Alpha Player",price=price)
        scope=SettlementScope("synthetic_scope",tuple(PairRule(b["key"],m,"test","test","synthetic_scope","synthetic_scope",
            NOW-timedelta(hours=1),NOW+timedelta(hours=1)) for b in event["bookmakers"] for m in ("player_points","h2h","spreads","totals")))
        config,sink=self.private_run(scope=scope)
        result,graded=self.runner(slot=None,private_research=config)
        self.assertEqual(result["capture"]["status"],"PRIVATE_CAPTURE_VERIFIED")
        self.assertEqual(result["provider_requests"],1);self.assertEqual(graded,0)
        self.assertEqual(result["private_publication"]["status"],"PRIVATE_FEED_PUBLISHED")
        self.assertEqual(result["private_publication"]["db_requests"],1)
        self.assertEqual(result["private_publication"]["provider_requests"],0)
        self.assertEqual(result["private_publication"]["candidates"],4)
        self.assertEqual(len(sink.calls),1)
        f=sink.calls[0]["p_feed"];self.assertEqual(f["status"],"RESEARCH_ONLY")
        rows={r["market"]:r for r in f["candidates"]}
        self.assertEqual(set(rows),{"player_points","h2h","spreads","totals"})
        self.assertEqual(rows["player_points"]["line"],5.5)
        self.assertIsNone(rows["h2h"]["line"])
        self.assertEqual(rows["spreads"]["line"],-3.5)
        self.assertEqual(rows["totals"]["line"],220.5)
        self.assertEqual(len(f["tickets"]),6)
        game_tickets=[t for t in f["tickets"] if all(f["candidates"][i]["market"] in
                      ("h2h","spreads","totals") for i in t["legs"])]
        self.assertEqual(len(game_tickets),3)
        self.assertTrue(all(t["joint_status"]=="FROZEN_RECEIPT_UNVERIFIED" and
                            t["all_win_probability"] is None for t in game_tickets))
        for r in rows.values():
            self.assertEqual(r["american_price"],120)
            self.assertEqual(r["reference_count"],3)
        self.assertEqual(f["plays"],[]);self.assertFalse(f["promotion"])
        self.assertEqual(config.slot.verified_release_sha(),SHA)
        self.assertEqual(self.store.writes,2)
        self.assertEqual(self.store.runner_calls.count("metadata"),1)
        self.assertEqual(self.store.runner_calls[-1],"lease_release")
        for forbidden in ("Alpha Player","american_price","market_probability","p_owner","private_feed","nba:100"):
            self.assertNotIn(forbidden,json.dumps(result))
        self.assertEqual(config.complete(result["capture"])["db_requests"],0)
        self.assertEqual(len(sink.calls),1)

    def test_default_private_runner_delivers_all_formats_once(self):
        from scripts.v2_settlement_scope import PairRule,SettlementScope
        event=self.board[0]
        other=deepcopy(event);other.update(id="200",home_team="Home Two",away_team="Away Two")
        for b in other["bookmakers"]:
            for m in b["markets"]:
                for o in m["outcomes"]:
                    if o["name"] in ("Home","Away"):o["name"]+=" Two"
                    if "player_id" in o:o["player_id"]="nba:200"
        self.board.append(other)
        for e in self.board:
            for b in e["bookmakers"]:
                prices=(120,-140) if b["key"]=="hardrock" else (-160,140)
                for m in b["markets"]:
                    for o,price in zip(m["outcomes"],prices):
                        o.update(price=price)
                        if "player_id" in o:o["description"]="Alpha Player" if e is event else "Beta Player"
        scope=SettlementScope("synthetic_scope",tuple(PairRule(b["key"],m,"test","test","synthetic_scope","synthetic_scope",
            NOW-timedelta(hours=1),NOW+timedelta(hours=1)) for b in event["bookmakers"] for m in ("player_points","h2h","spreads","totals")))
        config,sink=self.private_run(scope=scope)
        result,graded=self.runner(slot=None,private_research=config)
        self.assertEqual(result["capture"]["status"],"PRIVATE_CAPTURE_VERIFIED")
        self.assertEqual(result["private_publication"]["status"],"PRIVATE_FEED_PUBLISHED")
        self.assertEqual((result["provider_requests"],result["private_publication"]["db_requests"],graded),(1,1,0))
        self.assertEqual(len(sink.calls),1)
        f=sink.calls[0]["p_feed"]
        self.assertEqual(len(f["candidates"]),8)
        self.assertEqual(len(f["tickets"]),20)
        self.assertEqual({(t["kind"],any(f["candidates"][i]["market"].startswith("player_") for i in t["legs"]))
                          for t in f["tickets"]},
                         {(k,p) for k in ("SGP","MULTI_GAME","MIXED") for p in (True,False)})
        self.assertTrue(all(t["all_win_probability"] is None for t in f["tickets"]))
        self.assertEqual(f["plays"],[]);self.assertFalse(f["promotion"])
        self.assertEqual(self.api.calls,1);self.assertEqual(self.store.writes,2)
        self.assertEqual(self.store.runner_calls[-1],"lease_release")

    def test_runner_private_preflight_held_before_store_or_provider(self):
        for args in ([],["--force-capture"],["--probe-results"]):
            config,sink=self.private_run(rest={**REST,"authorized":False} if not args else REST)
            result,graded=self.runner(slot=None,private_research=config,args=args)
            self.assertEqual(result["status"],"PRIVATE_RESEARCH_PREFLIGHT_HELD")
            self.assertEqual(self.store.runner_calls,[])
            self.assertEqual(result["provider_requests"],0);self.assertEqual(graded,0)
            self.assertEqual(sink.calls,[])
        self.assertEqual(self.store.writes,0);self.assertEqual(self.api.calls,0)

    def test_runner_private_release_mismatch_never_pulls(self):
        sha="b"*40
        config,sink=self.private_run(rest={**REST,"proof_head_sha":sha},release_sha=sha)
        result,graded=self.runner(slot=None,private_research=config)
        self.assertEqual(result["capture"]["status"],"EXPANDED_RELEASE_MISMATCH")
        self.assertEqual(result["private_publication"]["status"],"PRIVATE_FEED_CAPTURE_HELD")
        self.assertEqual((result["provider_requests"],graded),(0,0))
        self.assertEqual(self.store.writes,0);self.assertEqual(sink.calls,[])

    def test_runner_private_not_due_no_publication(self):
        config,sink=self.private_run()
        result,graded=self.runner(slot=None,private_research=config,work={"capture_count_today":24})
        self.assertEqual(result["capture"],"NOT_DUE")
        self.assertEqual(result["private_publication"]["db_requests"],0)
        self.assertEqual((result["provider_requests"],graded),(0,0))
        self.assertEqual(sink.calls,[])

    def test_runner_private_storage_failure_preserves_core_without_publish(self):
        self.store.bad=True;config,sink=self.private_run()
        result,graded=self.runner(slot=None,private_research=config)
        self.assertEqual(result["capture"]["status"],"CORE_VERIFIED_EXPANDED_STORAGE_HELD")
        self.assertEqual(result["private_publication"]["db_requests"],0)
        self.assertEqual((result["provider_requests"],graded),(1,0))
        self.assertEqual(self.store.writes,2);self.assertEqual(sink.calls,[])

    def test_runner_private_held_and_ack_unknown_no_retry(self):
        config,sink=self.private_run(ack=StoreUnavailable("Private research HTTP 402"))
        result,graded=self.runner(slot=None,private_research=config)
        self.assertEqual(result["capture"]["status"],"PRIVATE_CAPTURE_VERIFIED")
        self.assertEqual(result["private_publication"]["status"],"PRIVATE_FEED_ACK_UNKNOWN")
        self.assertEqual((result["provider_requests"],graded),(1,0))
        self.assertEqual(sink.calls[0]["p_feed"]["status"],"HELD")
        self.assertEqual(config.complete(result["capture"])["db_requests"],0)
        self.assertEqual(len(sink.calls),1)
