"""One explicit existing due-slot replacement, aggregate coverage only.

No scheduler, raw odds logging, private-feed write, recommendation or promotion.
The same-SHA REST proof, actual catalog, identifier probe, shared writer lease,
fresh provider quota and exact entitlement all precede the single request.
"""
from datetime import timedelta
import json
import os
import time
from scripts.v2_nba_live_aligned_capture import now, wait_for_probe
from scripts.v2_nba_recovery_operator import gh_api, head
from scripts.v2_nba_release_readiness import PrivateTableProbe, schema_verified
from scripts.v2_nba_rest_probe_request import current_request
from scripts.v2_nba_rest_proof import rest_verified
from scripts.v2_nba_private_receipts import ReceiptTransport
from scripts.v2_nba_expanded_capture import ExpandedCaptureSession
from scripts.v2_nba_expanded_slot import ExpandedSlot, PATH, QUERY
from scripts.v2_nba_slot_coverage import coverage
from scripts.nba_crossbook_coverage_probe import stamp
from scripts.nba_crossbook_forward import main as forward
from scripts.propline_store import PROJECT_URL, StoreUnavailable

CATALOG="rpc/prop_shop_v2_nba_expanded_catalog"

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

def run(request,sha,*,api,transport_factory,request_loader,clock=now,sleep=time.sleep,
        forward_runner=forward):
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
        transport=transport_factory()
        catalog=transport.bounded_request(CATALOG,limit=4096)
        if not isinstance(catalog,dict) or set(catalog)!={"expanded_schema","aligned_schema","observed_at"}:
            return report("HOLD_CATALOG",provider_requests=0)
        observed=stamp(catalog["observed_at"])
        expanded,aligned=catalog["expanded_schema"],catalog["aligned_schema"]
        if not (observed and timedelta(0)<=clock()-observed<=timedelta(seconds=60)
                and schema_verified(expanded,"expanded") and schema_verified(aligned,"aligned")):
            return report("HOLD_CATALOG",provider_requests=0)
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
        attempts=None
        result=forward_runner(expanded_slot=slot,clock=clock)
        attempts=result.get("provider_requests",0)
        capture=result.get("capture")
        if not isinstance(capture,dict) or capture.get("status")!="PRIVATE_CAPTURE_VERIFIED":
            reason=capture.get("status") if isinstance(capture,dict) else str(capture or result.get("status"))
            return report("HOLD_EXPANDED_CAPTURE",reason=reason,provider_requests=attempts)
        board,archive=slot.verified_snapshot()
        counts=coverage(board,archive,clock())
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
    if result["status"]!="PRIVATE_EXPANDED_COVERAGE_VERIFIED":raise SystemExit(1)

if __name__=="__main__":main()
