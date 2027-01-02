"""Bounded NBA-only recurring research. No recommendations or public odds."""
from collections import defaultdict
import datetime as dt
import json
import math
import os
import re
import sys
import uuid
from scripts.nba_crossbook_coverage_probe import SPORT, MARKETS, UTC, stamp, good_point
from scripts import nba_crossbook_capture as capture

MAX_DAILY_CAPTURES = 24
MAX_DAILY_GRADES = 12
MAX_BYTES = 120 * 1024 * 1024
MIN_DELAY = dt.timedelta(minutes=6)
BROAD_DELAY = dt.timedelta(hours=2)

def due_capture(work, starts, now, force=False):
    if work["bytes"] >= MAX_BYTES or work["capture_count_today"]>=MAX_DAILY_CAPTURES:
        return False
    deltas=[stamp(t)-now for t in starts if stamp(t) and stamp(t)>now+dt.timedelta(minutes=2)
            and stamp(t)<=now+dt.timedelta(hours=24)]
    if not deltas:
        return False
    last=stamp(work.get("last_capture"))
    if last and now-last<MIN_DELAY: return False
    return force or not last or now-last>=BROAD_DELAY or min(deltas)<=dt.timedelta(minutes=15)

def parse_results(data, event, tipoff, now, receipt):
    """Require provider ID, a final event, internally consistent resolved
    results. Void/missing/conflicting actuals remain ungraded, not losses."""
    if (not isinstance(data,dict) or str(data.get("id"))!=event or
        data.get("sport_key")!=SPORT or data.get("status")!="final"
        or (data.get("commence_time") is not None and stamp(data.get("commence_time"))!=tipoff)):
        return [], {"status":"NOT_VERIFIED_FINAL"}
    values=defaultdict(set); times=defaultdict(list); conflicts=set()
    no_id=0
    for b in data.get("bookmakers",[]):
        if b.get("key")!="hardrock": continue
        for m in b.get("markets",[]):
            market=m.get("key")
            if market not in MARKETS or m.get("team") or m.get("period"): continue
            for o in m.get("outcomes",[]):
                pid=o.get("player_id")
                if not isinstance(pid,str) or not re.fullmatch(r"nba:\d+",pid):
                    no_id+=1; continue
                key=(market,pid)
                actual,point,res=o.get("actual_value"),o.get("point"),o.get("resolution")
                resolved=stamp(o.get("resolved_at"))
                if res=="void":
                    conflicts.add(key); continue
                if res not in ("won","lost","push"):
                    continue
                if not resolved or not tipoff<=resolved<=now:
                    conflicts.add(key); continue
                side=str(o.get("name","")).lower()
                if not good_point(actual) or actual!=int(actual) or not good_point(point) or side not in ("over","under"):
                    conflicts.add(key); continue
                expect="push" if actual==point else "won" if ((actual>point)==(side=="over")) else "lost"
                if res!=expect:
                    conflicts.add(key); continue
                values[key].add(int(actual)); times[key].append(resolved)
    rows=[{"receipt_id":receipt,"event_id":event,"tipoff":tipoff.isoformat(),"market":m,"player_id":p,
           "actual":next(iter(v)),"resolved_at":max(times[m,p]).isoformat()}
          for (m,p),v in values.items() if len(v)==1 and (m,p) not in conflicts]
    return rows,{"status":"FINAL_PARSED","actuals":len(rows),"outcomes_missing_id":no_id,
                 "conflicting_contracts":len(conflicts|{k for k,v in values.items() if len(v)!=1})}

def parse_archived_results(archive,event,tipoff,now,receipt):
    """Reuse only explicitly identified, complete Hard Rock result archives.
    Old name-only records are not proof of provider player identity.
    """
    if (not isinstance(archive,dict) or archive.get("sport")!=SPORT
        or str(archive.get("provider_event_id"))!=event or stamp(archive.get("commence_time"))!=tipoff):
        return [],"ARCHIVE_IDENTITY_UNAVAILABLE"
    retrieved=stamp(archive.get("retrieved_at"))
    rows=archive.get("grades")
    if not retrieved or not tipoff<=retrieved<=now or not isinstance(rows,list) or archive.get("graded_outcome_count")!=len(rows):
        return [],"ARCHIVE_INCOMPLETE"
    markets=defaultdict(list)
    for r in rows:
        if not isinstance(r,dict):
            return [],"ARCHIVE_INCOMPLETE"
        if r.get("market") not in MARKETS: continue
        pid=r.get("provider_player_id")
        resolved=stamp(r.get("resolved_at"))
        if (r.get("identity_source")!="provider_event_player_v1" or not isinstance(pid,str)
            or not re.fullmatch(r"nba:\d+",pid) or not resolved or not tipoff<=resolved<=retrieved
            or r.get("grade") not in ("won","lost","push","void")):
            return [],"ARCHIVE_IDENTITY_UNAVAILABLE"
        markets[r["market"]].append({"player_id":pid,"actual_value":r.get("actual"),"name":r.get("side"),
            "point":r.get("line"),"resolution":r.get("grade"),"resolved_at":r.get("resolved_at")})
    # Use the identical outcome-consistency and void rejection policy as the
    # fresh provider endpoint; no name matching or invented settlements.
    data={"id":event,"sport_key":SPORT,"status":"final","commence_time":tipoff.isoformat(),
          "bookmakers":[{"key":"hardrock","markets":[{"key":m,"outcomes":v} for m,v in markets.items()]}]}
    result,_=parse_results(data,event,tipoff,now,receipt)
    return result,"ARCHIVED_RESULTS_VALIDATED"

def archived_grade(store,event,tipoff,now,receipt):
    from urllib.parse import urlencode
    query=urlencode({"select":"sport,provider_event_id,commence_time,retrieved_at,graded_outcome_count,grades","sport":"eq."+SPORT,"provider_event_id":"eq."+event})
    archives=store._request("prop_shop_odds_history_events?"+query)
    if not isinstance(archives,list) or len(archives)>1:
        raise ValueError("Ambiguous archive response")
    if not archives:
        return None,"NO_ARCHIVE"
    rows,status=parse_archived_results(archives[0],event,tipoff,now,receipt)
    if not rows:
        return None,status
    keys=set()
    for offset in range(0,4000,500):
        query=urlencode({"select":"market,player_id","event_id":"eq."+event,"tipoff":"eq."+tipoff.isoformat(),
            "order":"capture_id.asc,book.asc,market.asc,player_id.asc","limit":500,"offset":offset})
        page=store._request("prop_shop_nba_crossbook_pairs?"+query)
        if not isinstance(page,list) or len(page)>500:
            raise ValueError("Invalid captured contract page")
        keys.update((r["market"],r["player_id"]) for r in page)
        if len(page)<500: break
    else:
        return None,"ARCHIVE_CAPTURE_LIMIT"
    available={(r["market"],r["player_id"]):r for r in rows}
    if not keys or not keys<=available.keys():
        return None,"ARCHIVE_PARTIAL_COVERAGE"
    return [available[k] for k in sorted(keys)],"ARCHIVE_COMPLETE_COVERAGE"

def grade(store,api,target,clock):
    event=str(target["event_id"]); tipoff=stamp(target["tipoff"])
    if not event.isdigit() or not tipoff or tipoff>clock()-dt.timedelta(hours=4):
        raise ValueError("Invalid grade target")
    rid=str(uuid.uuid4())
    rows,archive_status=archived_grade(store,event,tipoff,clock(),rid)
    if rows is None:
        data=api.get("/sports/"+SPORT+"/events/"+event+"/results",bookmakers="hardrock",markets=",".join(MARKETS))
        rows,report=parse_results(data,event,tipoff,clock(),rid)
        report["source"]="DIRECT_PROVIDER"
    else:
        report={"status":"FINAL_PARSED","actuals":len(rows),"source":"VERIFIED_ARCHIVE"}
    report["archive_status"]=archive_status
    if rows:
        store._request("prop_shop_nba_crossbook_results",rows)
    store._request("prop_shop_nba_crossbook_grade_attempts",{"receipt_id":rid,"event_id":event,"result_count":len(rows)})
    return report

def probe_results(store,api,clock):
    """One already-graded event to verify real response identity, no writes."""
    target=store._request("prop_shop_odds_history_events?select=provider_event_id,commence_time&sport=eq.basketball_nba&graded_outcome_count=gt.0&order=commence_time.desc&limit=1")
    if not isinstance(target,list) or not target: raise ValueError("No probe target")
    event=str(target[0]["provider_event_id"]); tipoff=stamp(target[0]["commence_time"])
    if not event.isdigit() or not tipoff or tipoff>=clock(): raise ValueError("Invalid probe target")
    data=api.get("/sports/"+SPORT+"/events/"+event+"/results",bookmakers="hardrock",markets=",".join(MARKETS))
    _,report=parse_results(data,event,tipoff,clock(),str(uuid.uuid4()))
    return report

def capture_due_slot(store,api,clock,work,starts,*,force=False,expanded_slot=None,lease_metadata=None,expected_release_sha=None):
    """One existing due slot; expanded execution is explicit and never forced."""
    if not due_capture(work,starts,clock(),force):
        return "NOT_DUE"
    if expanded_slot is not None:
        if force:
            return {"status":"EXPANDED_FORCE_HELD","provider_requests":0,"stop_provider":True}
        from scripts.v2_nba_expanded_slot import ExpandedSlot
        if not isinstance(expanded_slot,ExpandedSlot):
            raise ValueError("Invalid expanded slot")
        return expanded_slot.run(store,api,clock,lease_metadata=lease_metadata,expected_release_sha=expected_release_sha)
    from scripts.propline_provider import reserve_reached
    if reserve_reached(api.quota,clock()):
        return "NOT_DUE"
    return capture.run(store,api,clock)

def pilot_metadata(boards,states,observed_at):
    """Project the existing private metadata reads; do not make another GET.

    The release gate validates timestamps, exact shared-sport rows and quota.
    Preserve keys and values; a missing field or extra sport must hold.
    """
    manifest_fields=("sport","fetched_at","quote_count","quota")
    state_fields=("sport","status","next_due_at","attempted_at")
    try:
        if any(k!=v.get("sport") for source in (boards,states) for k,v in source.items()):
            return {}
        return {"observed_at":observed_at.isoformat(),
                "manifests":[{k:r[k] for k in manifest_fields} for r in boards.values()],
                "refresh_states":[{k:r[k] for k in state_fields} for r in states.values()]}
    except (KeyError,TypeError,AttributeError,ValueError):
        return {}


def main(*,expanded_slot=None,private_research=None,clock=None):
    from scripts.propline_history import HistoryAPI
    from scripts.propline_provider import ProviderUnavailable,reserve_reached
    from scripts.propline_store import PrivateStore,StoreUnavailable
    clock=clock or (lambda:dt.datetime.now(UTC))
    api=None;private_started=False
    try:
        if private_research is not None:
            from scripts.v2_nba_private_feed_publish import PrivateResearchRun
            if (not isinstance(private_research,PrivateResearchRun)
                    or (expanded_slot is not None and expanded_slot is not private_research.slot)):
                raise ValueError("Invalid private research run")
            expanded_slot=private_research.slot
            if "--force-capture" in sys.argv or "--probe-results" in sys.argv or not private_research.begin():
                out={"status":"PRIVATE_RESEARCH_PREFLIGHT_HELD","provider_requests":0,
                     "private_publication":{"status":"PRIVATE_FEED_PREFLIGHT_HELD","db_requests":0,"provider_requests":0,"promotion":False,"plays":[]}}
                print("NBA_CROSSBOOK_FORWARD:",json.dumps(out,separators=(",",":")))
                return out
            private_started=True
        store=PrivateStore(os.environ.get("SUPABASE_URL",""),os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
        with store.writer_lease(240) as renew:
            if not renew:
                out={"status":"WRITER_BUSY","provider_requests":0}
            else:
                boards,states=store.metadata(); now=clock()
                cooldown=any(s.get("status")=="rate_limited" and stamp(s.get("next_due_at"))
                             and stamp(s["next_due_at"])>now for s in states.values())
                if not boards or cooldown or any(reserve_reached(b.get("quota") or {},now) for b in boards.values()):
                    out={"status":"QUOTA_OR_COOLDOWN_HOLD","provider_requests":0}
                else:
                    api=HistoryAPI(os.environ.get("PROPLINE_API_KEY"),1 if expanded_slot is not None else 2,renew=renew,retries=0)
                    work=store._request("rpc/prop_shop_nba_crossbook_work",{})
                    if not isinstance(work,dict) or not isinstance(work.get("bytes"),int): raise ValueError("Invalid work state")
                    out={"status":"RESEARCH_ONLY","capture":"NOT_DUE","grade":"NOT_DUE"}
                    if "--probe-results" in sys.argv and expanded_slot is None:
                        out["result_probe"]=probe_results(store,api,clock)
                    out["capture"]=capture_due_slot(store,api,clock,work,
                        (boards.get(SPORT) or {}).get("event_starts",[]),force="--force-capture" in sys.argv,expanded_slot=expanded_slot,
                        lease_metadata=pilot_metadata(boards,states,now) if expanded_slot is not None else None,
                        expected_release_sha=private_research.release_sha if private_research is not None else None)
                    if isinstance(out["capture"],dict) and (out["capture"]["status"]=="PRIVATE_CAPTURE_VERIFIED" or
                            out["capture"].get("core",{}).get("status")=="PRIVATE_CAPTURE_VERIFIED"):
                        out["new_frozen_hypotheses"]=store._request("rpc/prop_shop_nba_crossbook_freeze",{})
                    if (expanded_slot is None and not (isinstance(out["capture"],dict) and out["capture"].get("stop_provider"))
                        and api.calls<2 and work.get("grade_target") and work["grade_attempts_today"]<MAX_DAILY_GRADES
                        and work["bytes"]<MAX_BYTES and not reserve_reached(api.quota,clock())):
                        out["grade"]=grade(store,api,work["grade_target"],clock)
                    if expanded_slot is None:
                        out["report"]=store._request("rpc/prop_shop_nba_crossbook_report",{})
                    out["provider_requests"]=api.calls
        # Research/publication has no provider usage and must not prolong the
        # shared odds-writer lease. Only the exact verified slot may publish.
        if private_research is not None:
            out["private_publication"]=private_research.complete(out.get("capture"))
        print("NBA_CROSSBOOK_FORWARD:",json.dumps(out,allow_nan=False,separators=(",",":")))
        return out
    except (ProviderUnavailable,StoreUnavailable,ValueError,TypeError,KeyError,AttributeError):
        if private_started:private_research.cancel()
        print("NBA_CROSSBOOK_FORWARD:",json.dumps({"status":"UNAVAILABLE","provider_requests":api.calls if api else 0}))
        raise SystemExit(1) from None

if __name__=="__main__": main()
