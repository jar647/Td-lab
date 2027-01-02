"""One explicit, server-only private dashboard publication from a verified slot.

No CLI, scheduler, provider request, readback, retries, public artifact or
promotion. Operator supplies authenticated release/REST and hosted schema
proof plus a privately configured owner UUID. The service key stays server-side.
"""
from copy import deepcopy
from datetime import datetime,timedelta,timezone
import json
import re
import urllib.error
import urllib.request
import uuid
from scripts.propline_store import PrivateStore,StoreUnavailable
from scripts.v2_nba_private_receipts import _NoRedirect,compact
from scripts.v2_nba_rest_proof import rest_verified
from scripts.v2_market_contracts import aware
from scripts.propline_provider import stamp
from scripts.v2_nba_expanded_capture import bind_archive
from scripts.v2_nba_expanded_pilot import run_verified_slot_pilot
from scripts.v2_nba_expanded_slot import ExpandedSlot
from scripts.v2_nba_private_feed import SCHEMA,MAX_ROWS,MAX_TICKETS,empty,number
from scripts.v2_nba_prop_markets import SUPPORTED_PROP_MARKETS
from scripts.v2_settlement_scope import GAME_MARKETS

RPC="rpc/prop_shop_v2_publish_nba_research"
MAX_BYTES=60000
ROOT={"schema","status","reason","evaluated_at","expires_at","candidates","tickets","promotion","plays"}
ROW={"fixture","market","selection","line","american_price","reference_count","market_probability","break_even",
     "conservative_conditional_ev","expires_at","status"}
TICKET={"kind","legs","joint_status","all_win_probability","combined_quote_status","status"}
JOINT={"JOINT_RESEARCH_VERIFIED","FROZEN_RECEIPT_UNVERIFIED","INVALID_TICKET_FIXTURE",
       "JOINT_DISTRIBUTION_UNAVAILABLE","JOINT_EVIDENCE_INVALID","ALIGNED_RESEARCH_VERIFIED","CROSS_GAME_BOUNDS_ONLY","GAME_GROUP_EVIDENCE_HELD",
       "ALIGNED_RECEIPT_UNVERIFIED","PUBLICATION_UNVERIFIED","FIXTURE_UNVERIFIED","QUOTE_CHRONOLOGY_UNVERIFIED",
       "INVALID_TICKET_MARKET","PLAYER_IDENTITY_UNVERIFIED","PLAYER_EVIDENCE_HELD","PLAYER_EVIDENCE_REQUIRED",
       "ALIGNED_EVIDENCE_INVALID"}
QUOTES={"ACTUAL_TICKET_QUOTE_REQUIRED","INVALID_OR_AMBIGUOUS_COMBINED_QUOTE","ACTUAL_QUOTE_DIAGNOSTIC_ONLY"}

def require(ok):
    if not ok:raise ValueError("Invalid private research projection")

def owner_id(value):
    return isinstance(value,str) and str(uuid.UUID(value))==value and uuid.UUID(value).int!=0

def schema_verified(row):
    return (isinstance(row,dict) and set(row)=={"status","table_present","publisher_present","permissions_verified","promotion"}
            and row["status"]=="PRIVATE_RESEARCH_SCHEMA_VERIFIED" and row["promotion"] is False
            and all(row[k] is True for k in ("table_present","publisher_present","permissions_verified")))

def fresh(generation,now):
    return aware(generation) and aware(now) and timedelta(0)<=now-generation<timedelta(minutes=5)

def projection(feed,generation,now):
    """Recheck whitelist, expiry, and ticket references at the transport boundary."""
    require(fresh(generation,now) and isinstance(feed,dict) and set(feed)==ROOT and
            feed["schema"]==SCHEMA and feed["promotion"] is False and feed["plays"]==[] and
            isinstance(feed["candidates"],list) and len(feed["candidates"])<=MAX_ROWS and
            isinstance(feed["tickets"],list) and len(feed["tickets"])<=MAX_TICKETS)
    if feed["status"]=="HELD":
        require(isinstance(feed["reason"],str) and re.fullmatch(r"[A-Z0-9_]{1,80}",feed["reason"]) and
                feed["evaluated_at"] is None and feed["expires_at"] is None and feed["candidates"]==[] and feed["tickets"]==[])
    else:
        evaluated,expires=stamp(feed["evaluated_at"]),stamp(feed["expires_at"])
        require(feed["status"]=="RESEARCH_ONLY" and feed["reason"] is None and evaluated and expires and
                generation<=evaluated<=now<expires<=generation+timedelta(minutes=5))
        unique=set()
        for r in feed["candidates"]:
            require(isinstance(r,dict) and set(r)==ROW and r["status"]=="RESEARCH_ONLY" and
                    r["market"] in (*SUPPORTED_PROP_MARKETS,*GAME_MARKETS))
            require(isinstance(r["fixture"],str) and 1<=len(r["fixture"])<=203 and r["fixture"]==r["fixture"].strip()
                    and all(ord(c)>=32 and ord(c)!=127 for c in r["fixture"]))
            require(isinstance(r["selection"],str) and 1<=len(r["selection"])<=106 and r["selection"]==r["selection"].strip()
                    and all(ord(c)>=32 and ord(c)!=127 for c in r["selection"]))
            line=r["line"]
            if r["market"]=="h2h":require(line is None)
            else:
                number(line,-1000 if r["market"]=="spreads" else 0,1000)
                require(line*2==int(line*2))
            price=r["american_price"]
            require(type(price) is int and 100<=abs(price)<=100000 and type(r["reference_count"]) is int and 3<=r["reference_count"]<=4)
            target=100/(100+price) if price>0 else -price/(100-price)
            probability=number(r["market_probability"],0,1)
            threshold=number(r["break_even"],0,1)
            require(abs(threshold-target)<1e-9 and probability>=threshold)
            number(r["conservative_conditional_ev"],0,1000)
            until=stamp(r["expires_at"])
            require(until and expires<=until<=generation+timedelta(minutes=5))
            key=(r["fixture"],r["market"],r["selection"],line)
            require(key not in unique);unique.add(key)
        unique=set()
        for t in feed["tickets"]:
            require(isinstance(t,dict) and set(t)==TICKET and t["status"]=="RESEARCH_ONLY" and
                    t["kind"] in ("SGP","MULTI_GAME","MIXED") and t["joint_status"] in JOINT and t["combined_quote_status"] in QUOTES)
            legs=t["legs"]
            require(isinstance(legs,list) and 2<=len(legs)<=6 and all(type(i) is int and 0<=i<len(feed["candidates"]) for i in legs)
                    and len(set(legs))==len(legs))
            fixtures={feed["candidates"][i]["fixture"] for i in legs}
            require((t["kind"]=="SGP" and len(fixtures)==1 and len(legs)<=3) or
                    (t["kind"]=="MULTI_GAME" and len(fixtures)==len(legs)) or
                    (t["kind"]=="MIXED" and 1<len(fixtures)<len(legs)))
            key=tuple(sorted(legs));require(key not in unique);unique.add(key)
            if t["joint_status"] in ("ALIGNED_RESEARCH_VERIFIED","JOINT_RESEARCH_VERIFIED"):
                pure_game=all(feed["candidates"][i]["market"] in GAME_MARKETS for i in legs)
                require(t["kind"]=="SGP" and pure_game==(t["joint_status"]=="JOINT_RESEARCH_VERIFIED"))
                number(t["all_win_probability"],0,1)
            else:require(t["all_win_probability"] is None)
    require(len(compact(feed))<=MAX_BYTES)
    return deepcopy(feed)

class ResearchFeedTransport(PrivateStore):
    """Fixed RPC only; scalar acknowledgement and small request, no redirect."""
    def __init__(self,url,key,opener=None):
        super().__init__(url,key,opener or urllib.request.build_opener(_NoRedirect()).open)
    def publish_projection(self,payload):
        raw=compact(payload)
        if len(raw)>MAX_BYTES+512:raise StoreUnavailable("Private research request exceeds limit")
        req=urllib.request.Request(self.url+"/rest/v1/"+RPC,data=raw,headers={
            "apikey":self.key,"Authorization":"Bearer "+self.key,"Accept":"application/json",
            "Content-Type":"application/json","Cache-Control":"no-store"},method="POST")
        try:
            with self.opener(req,timeout=15) as response:
                body=response.read(257)
                if len(body)>256:raise StoreUnavailable("Private research acknowledgement exceeded limit")
                ack=json.loads(body)
                if type(ack) is not bool:raise StoreUnavailable("Invalid private research acknowledgement")
                return ack
        except urllib.error.HTTPError as exc:
            raise StoreUnavailable("Private research HTTP "+str(exc.code)) from None
        except (ValueError,OSError,TimeoutError):
            raise StoreUnavailable("Private research transport unavailable") from None

class PrivateResearchPublisher:
    """One verified capture handoff, one optional RPC, aggregate result only."""
    def __init__(self,transport,authorize,owner,release_sha,clock=lambda:datetime.now(timezone.utc)):
        if (not callable(authorize) or not callable(clock) or not owner_id(owner)
                or not isinstance(release_sha,str) or not re.fullmatch(r"[a-f0-9]{40}",release_sha)):
            raise ValueError("Private publication authorization required")
        self.transport=transport;self.authorize=authorize;self.owner=owner;self.release_sha=release_sha
        self.clock=clock;self.closed=False
    def _authorization(self):
        proof,schema,observed_at=deepcopy(self.authorize())
        now=self.clock()
        require(rest_verified(proof,now,self.release_sha) and schema_verified(schema) and
                aware(observed_at) and timedelta(0)<=now-observed_at<=timedelta(minutes=15))
        return proof,observed_at,now

    def ready(self):
        """Check supplied proof before allocating a capture or contacting the store."""
        if self.closed:return False
        try:self._authorization();return True
        except Exception:return False

    def publish_slot(self,slot,*,verified_settlement,evidence,game_receipt=None,game_publication=None,
                     legs=2,kind="SGP",ticket_quotes=()):
        out={"status":"PRIVATE_FEED_HELD","db_requests":0,"provider_requests":0,"promotion":False,"plays":[]}
        if self.closed:return {**out,"status":"PRIVATE_FEED_SESSION_CLOSED"}
        self.closed=True
        # Revalidate original bytes, capture timestamp and hosted authorization
        # immediately before running research. No externally supplied feed.
        try:
            require(isinstance(slot,ExpandedSlot))
            board,archive=slot.verified_snapshot()
            generation=stamp(archive["captured_at"]);now=self.clock()
            require(fresh(generation,now))
            bind_archive(board,generation,archive["capture_id"],archive,now)
            proof,observed_at,now=self._authorization()
            require(fresh(generation,now))
        except Exception:
            return {**out,"status":"PRIVATE_FEED_PREFLIGHT_HELD"}
        try:
            result=run_verified_slot_pilot(slot,verified_settlement=verified_settlement,evidence=evidence,
                game_receipt=game_receipt,game_publication=game_publication,legs=legs,kind=kind,
                ticket_quotes=ticket_quotes,clock=self.clock)
            require(result["status"]=="RESEARCH_ONLY" and result["capture_status"]=="PRIVATE_EXPANDED_CAPTURE_VERIFIED"
                    and result["provider_requests"]==0 and result["db_requests"]==0 and result["promotion"] is False and result["plays"]==[])
            # Do not accidentally associate another snapshot's report with this
            # generation if a callback or other caller replaced the slot.
            board2,archive2=slot.verified_snapshot()
            require(board2==board and archive2==archive)
            feed=result["research"]["private_feed"]
        except Exception:
            return {**out,"status":"PRIVATE_FEED_RESEARCH_UNVERIFIED"}
        try:
            now=self.clock()
            require(fresh(generation,now) and rest_verified(proof,now,self.release_sha) and
                    timedelta(0)<=now-observed_at<=timedelta(minutes=15))
            # Expired evidence from a still-current verified capture publishes
            # only a hold, clearing older data; never revives a stale price.
            if isinstance(feed,dict) and feed.get("status")=="RESEARCH_ONLY":
                expiry=stamp(feed.get("expires_at"))
                if expiry and expiry<=now:
                    feed=empty("EVIDENCE_EXPIRED_OR_UNVERIFIED")
            payload={"p_owner":self.owner,"p_generation":generation.astimezone(timezone.utc).isoformat(),
                     "p_feed":projection(feed,generation,now)}
        except Exception:
            return {**out,"status":"PRIVATE_FEED_PROJECTION_HELD"}
        out["db_requests"]=1
        try:
            ack=self.transport.publish_projection(payload)
            if type(ack) is not bool:raise StoreUnavailable("Invalid private research acknowledgement")
        except Exception:
            return {**out,"status":"PRIVATE_FEED_ACK_UNKNOWN"}
        if not ack:return {**out,"status":"PRIVATE_FEED_NEWER_OR_DUPLICATE"}
        if feed["status"]=="HELD":return {**out,"status":"PRIVATE_FEED_HOLD_PUBLISHED"}
        expiry=stamp(feed["expires_at"])
        completed=self.clock()
        if not aware(completed) or completed>=expiry:return {**out,"status":"PRIVATE_FEED_PUBLISHED_EXPIRED"}
        return {**out,"status":"PRIVATE_FEED_PUBLISHED","candidates":len(feed["candidates"]),"tickets":len(feed["tickets"])}


class PrivateResearchRun:
    """Explicit server-only pairing for one existing due capture slot.

    The forward runner binds both steps to the same tested release. Research
    runs after the shared odds-writer lease is released, so simulation work
    never extends that lease. The database generation guard handles overlap.
    """
    def __init__(self,slot,publisher,*,verified_settlement,evidence,game_receipt=None,
                 game_publication=None,legs=2,kind="SGP",ticket_quotes=()):
        require(isinstance(slot,ExpandedSlot) and isinstance(publisher,PrivateResearchPublisher)
                and isinstance(evidence,(list,tuple)) and len(evidence)<=16
                and type(legs) is int and 2<=legs<=6 and kind in ("SGP","MULTI_GAME","MIXED")
                and not (kind=="SGP" and legs>3) and not (kind=="MIXED" and legs<3)
                and isinstance(ticket_quotes,(tuple,list)) and len(ticket_quotes)<=64)
        self.slot=slot;self.publisher=publisher
        self.options=deepcopy(dict(verified_settlement=verified_settlement,evidence=evidence,
            game_receipt=game_receipt,game_publication=game_publication,legs=legs,kind=kind,ticket_quotes=ticket_quotes))
        self.closed=False;self._ready=False
    @property
    def release_sha(self):return self.publisher.release_sha
    def begin(self):
        if self.closed:return False
        self.closed=True
        self._ready=(not self.slot.closed and not self.slot.session.closed and self.publisher.ready())
        return self._ready
    def cancel(self):
        self.closed=True;self._ready=False
    def complete(self,capture):
        base={"status":"PRIVATE_FEED_CAPTURE_HELD","db_requests":0,"provider_requests":0,"promotion":False,"plays":[]}
        if not self._ready:return base
        self._ready=False
        if (not isinstance(capture,dict) or capture.get("status")!="PRIVATE_CAPTURE_VERIFIED"
            or capture.get("provider_requests")!=1 or capture.get("promotion") is not False):return base
        try:
            if self.slot.verified_release_sha()!=self.release_sha:return {**base,"status":"PRIVATE_FEED_RELEASE_MISMATCH"}
        except StoreUnavailable:return base
        return self.publisher.publish_slot(self.slot,**self.options)
