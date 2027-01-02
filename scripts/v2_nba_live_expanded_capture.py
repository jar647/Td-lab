"""One explicit existing due-slot replacement, aggregate coverage only.

No scheduler, raw odds logging, recommendation or promotion. An explicit
separate research request may publish an owner-scoped projection.
The same-SHA REST proof, actual catalog, identifier probe, shared writer lease,
fresh provider quota and exact entitlement all precede the single request.
"""
from datetime import timedelta
from collections import Counter
from urllib.parse import urlencode
import json
import os
import time
from scripts.v2_nba_live_aligned_capture import now, wait_for_probe
from scripts.v2_nba_recovery_operator import gh_api, head
from scripts.v2_nba_release_readiness import PrivateTableProbe, schema_verified
from scripts.v2_nba_rest_probe_request import current_request
from scripts.v2_nba_rest_proof import rest_verified
from scripts.v2_nba_private_receipts import ReceiptTransport,ReceiptSession,TABLE,HEX
from scripts.v2_nba_private_feed_publish import (PrivateResearchRun,PrivateResearchPublisher,ResearchFeedTransport,owner_id,schema_verified as research_schema_verified)
from scripts.v2_settlement_scope import SettlementScope
from scripts.v2_nba_settlement_review import reviewed_scope
from scripts.v2_nba_expanded_capture import ExpandedCaptureSession
from scripts.v2_nba_expanded_slot import ExpandedSlot, PATH, QUERY
from scripts.v2_nba_slot_coverage import coverage
from scripts.nba_crossbook_coverage_probe import stamp
from scripts.nba_crossbook_forward import main as forward
from scripts.propline_store import PROJECT_URL, StoreUnavailable

CATALOG="rpc/prop_shop_v2_nba_expanded_catalog"
RESEARCH_CATALOG="rpc/prop_shop_v2_nba_research_catalog"

def report(status,**kw):
    return {"status":status,"promotion":False,"plays":[],**kw}

def entitlement_valid(proof,clock):
    try:
        checked,expires=stamp(proof["verified_at"]),stamp(proof["expires_at"])
        t=clock()
        return (proof["source"] in ("provider_documentation","provider_support") and
            proof["path"]==PATH and proof["query"]==QUERY and proof["entitled"] is True and
            type(proof["core_units"]) is int and proof["core_units"]==1 and
            type(proof["expanded_units"]) is int and proof["expanded_units"]==1 and
            checked is not None and expires is not None and checked<=t<expires and
            t-checked<=timedelta(days=7))
    except (KeyError,TypeError,ValueError,AttributeError):return False

def usable_scope(scope,t):
    if not isinstance(scope,SettlementScope):return False
    try:
        counts=Counter(m for _,m in scope.approved(t))
        return any(n>=4 for n in counts.values()) # target plus three independent peers
    except ValueError:return False

def recover_evidence(game,transport,permitted,proof,clock):
    # Optional one-game evidence. Missing or ambiguous receipts do not invent
    # joint probabilities; the separate single-market analysis may still run.
    if game is None:return []
    if not permitted():raise StoreUnavailable("Expired research request")
    path=TABLE+"?"+urlencode({"select":"receipt_digest","game_id":"eq."+game,
                            "tipoff":"gt."+clock().isoformat(),"limit":2})
    rows=transport.bounded_request(path,limit=512)
    if not isinstance(rows,list) or len(rows)!=1:return []
    row=rows[0]
    if not isinstance(row,dict) or set(row)!={"receipt_digest"} or not isinstance(row["receipt_digest"],str) or not HEX.fullmatch(row["receipt_digest"]):return []
    def authorize():
        if not permitted():raise StoreUnavailable("Expired research request")
        return proof
    return [ReceiptSession(transport,authorize,clock=clock).recover(game,row["receipt_digest"])]

def run(request,sha,*,api,transport_factory,request_loader,clock=now,sleep=time.sleep,
        forward_runner=forward,scope_loader=reviewed_scope,research_transport_factory=None):
    attempts=0
    try:
        proof=request.get("expanded_entitlement") if isinstance(request,dict) else None
        def guard():return request_loader(clock())==request and entitlement_valid(proof,clock)
        if not guard():return report("HOLD_EXPLICIT_ENTITLEMENT",provider_requests=0)
        git=wait_for_probe(api,sha,guard,clock=clock,sleep=sleep)
        if git is None:return report("HOLD_SAME_COMMIT_REST_PROOF",provider_requests=0)
        def permitted():
            return guard() and head(api)==sha and rest_verified(git["rest_proof"],clock(),sha)
        if not permitted():return report("HOLD_CHANGED_OR_EXPIRED",provider_requests=0)
        research=request.get("private_research")
        scope=None
        if research is not None:
            scope=scope_loader(clock())
            if not usable_scope(scope,clock()):return report("HOLD_SETTLEMENT_SCOPE",provider_requests=0)
        transport=transport_factory()
        catalog=transport.bounded_request(RESEARCH_CATALOG if research is not None else CATALOG,limit=4096)
        expected={"expanded_schema","aligned_schema","observed_at"}
        if research is not None:expected|={"research_schema","owner_id"}
        if not isinstance(catalog,dict) or set(catalog)!=expected:
            return report("HOLD_CATALOG",provider_requests=0)
        observed=stamp(catalog["observed_at"])
        expanded,aligned=catalog["expanded_schema"],catalog["aligned_schema"]
        if not (observed and timedelta(0)<=clock()-observed<=timedelta(seconds=60)
                and schema_verified(expanded,"expanded") and schema_verified(aligned,"aligned")):
            return report("HOLD_CATALOG",provider_requests=0)
        if research is not None:
            try:valid_owner=owner_id(catalog["owner_id"])
            except (ValueError,TypeError):valid_owner=False
            if not valid_owner or not research_schema_verified(catalog["research_schema"]):
                return report("HOLD_RESEARCH_OWNER_OR_SCHEMA",provider_requests=0)
        def probe_authorization():
            if not permitted():raise StoreUnavailable("Expired pilot")
            return git["rest_proof"],expanded,aligned
        tables=PrivateTableProbe(transport,probe_authorization,clock=clock).run()
        if tables["status"]!="PRIVATE_TABLE_REST_VERIFIED":
            return report("HOLD_PRIVATE_TABLES",provider_requests=0)
        def slot_authorization():
            if not permitted():return None
            # Real metadata is read under the existing shared writer lease
            # and supplied by capture_due_slot, never from the request file.
            return {"readiness_inputs":{**git,"expanded_schema":expanded,"aligned_schema":aligned,
                "table_probe":tables,"metadata":{}},"provider_entitlement":proof}
        def storage_authorization():
            if not permitted():raise StoreUnavailable("Expired pilot")
            return {**git["rest_proof"],"expanded_schema_verified":True}
        slot=ExpandedSlot(ExpandedCaptureSession(transport,storage_authorization,clock=clock),slot_authorization)
        # The existing forward runner acquires the shared writer lease,
        # checks actual due-capture work and enforces one request/no retries.
        # After calling it, never report zero usage on an unknown exception.
        if research is not None:
            if not permitted():return report("HOLD_CHANGED_OR_EXPIRED",provider_requests=0)
            evidence=recover_evidence(research["evidence_game_id"],transport,permitted,git["rest_proof"],clock)
            def research_authorization():
                if not permitted() or not usable_scope(scope,clock()):raise StoreUnavailable("Research authorization held")
                return git["rest_proof"],catalog["research_schema"],observed
            factory=research_transport_factory or (lambda:ResearchFeedTransport(transport.url,transport.key))
            publisher=PrivateResearchPublisher(factory(),research_authorization,catalog["owner_id"],sha,clock)
            private=PrivateResearchRun(slot,publisher,verified_settlement=scope,evidence=evidence)
            attempts=None
            result=forward_runner(private_research=private,clock=clock)
        else:
            attempts=None
            result=forward_runner(expanded_slot=slot,clock=clock)
        attempts=result.get("provider_requests",0)
        capture=result.get("capture")
        if not isinstance(capture,dict) or capture.get("status")!="PRIVATE_CAPTURE_VERIFIED":
            reason=capture.get("status") if isinstance(capture,dict) else str(capture or result.get("status"))
            return report("HOLD_EXPANDED_CAPTURE",reason=reason,provider_requests=attempts)
        board,archive=slot.verified_snapshot()
        counts=coverage(board,archive,clock())
        if research is not None:
            publication=result.get("private_publication",{})
            status=publication.get("status")
            if status!="PRIVATE_FEED_PUBLISHED":
                return report("HOLD_PRIVATE_RESEARCH_PUBLICATION",provider_requests=attempts,
                    publication_status=status if status in ("PRIVATE_FEED_HOLD_PUBLISHED","PRIVATE_FEED_PUBLISHED_EXPIRED","PRIVATE_FEED_ACK_UNKNOWN","PRIVATE_FEED_NEWER_OR_DUPLICATE") else "HELD",coverage=counts)
            return report("PRIVATE_RESEARCH_PUBLICATION_VERIFIED",provider_requests=attempts,coverage=counts,
                candidates=publication["candidates"],tickets=publication["tickets"])
        return report("PRIVATE_EXPANDED_COVERAGE_VERIFIED",provider_requests=attempts,coverage=counts,
                      stored_pairs=capture["expanded"]["stored_pairs"])
    except Exception:
        return report("HOLD_EXPANDED_RUNNER",provider_requests=attempts)

def main():
    try:
        request=current_request(now())
        result=run(request,os.environ.get("GITHUB_SHA",""),api=gh_api,
            transport_factory=lambda:ReceiptTransport(PROJECT_URL,os.environ.get("SUPABASE_SERVICE_ROLE_KEY","")),
            request_loader=current_request)
    except Exception:result=report("HOLD_EXPANDED_RUNNER",provider_requests=None)
    print("NBA_V2_LIVE_EXPANDED_CAPTURE",json.dumps(result,separators=(",",":"),allow_nan=False))
    if result["status"] not in ("PRIVATE_EXPANDED_COVERAGE_VERIFIED","PRIVATE_RESEARCH_PUBLICATION_VERIFIED"):raise SystemExit(1)

if __name__=="__main__":main()
