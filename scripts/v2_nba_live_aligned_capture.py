"""Explicit one-game secret-backed V2 receipt runner; no odds or AI calls.

Only a first-attempt, single-parent request-only push with aligned_game_id
may authorize this job. The independent same-SHA REST probe must complete
successfully first. Never logs private draws, provider IDs or credentials.
"""
from datetime import datetime, timezone
import json
import os
import time
from scripts.v2_nba_aligned_capture import capture_and_publish, read_sources, report
from scripts.v2_nba_recovery_operator import collect_github, gh_api, head, complete_list, ROOT, BRANCH, REST
from scripts.v2_nba_rest_probe_request import current_request
from scripts.v2_nba_rest_proof import rest_verified
from scripts.v2_nba_private_receipts import ReceiptTransport
from scripts.propline_store import PROJECT_URL, StoreUnavailable

CATALOG="rpc/prop_shop_v2_nba_aligned_catalog"
MAX_CATALOG_RESPONSE=2048
MAX_WAIT_CHECKS=24
WAIT_SECONDS=5


def now():return datetime.now(timezone.utc)


def wait_for_probe(api,sha,guard,*,clock=now,sleep=time.sleep):
    """Wait only for pending GitHub workflow metadata; no REST retries."""
    path=ROOT+"/actions/workflows/"+REST+"/runs?branch="+BRANCH+"&event=push&head_sha="+sha+"&per_page=2"
    for i in range(MAX_WAIT_CHECKS):
        if not guard() or head(api)!=sha:return None
        rows=complete_list(api(path),"workflow_runs",1)
        if rows:
            r=rows[0]
            if r.get("head_sha")!=sha or r.get("run_attempt")!=1:return None
            if r.get("status")=="completed":
                if r.get("conclusion")!="success":return None
                git=collect_github(api,clock)
                return git if git["head_sha"]==sha and rest_verified(git["rest_proof"],clock(),sha) else None
            if r.get("status") not in ("queued","in_progress","requested","waiting","pending"):return None
        if i+1<MAX_WAIT_CHECKS:sleep(WAIT_SECONDS)
    return None


class Catalog:
    """At most two small read-only catalog calls, no receipt rows or retries."""
    def __init__(self,transport,guard):self.transport=transport;self.guard=guard;self.calls=0;self.closed=False
    def __call__(self):
        if self.closed or self.calls>=2 or not self.guard():raise StoreUnavailable("Catalog gate held")
        self.calls+=1
        try:
            r=self.transport.bounded_request(CATALOG,limit=MAX_CATALOG_RESPONSE)
            if not isinstance(r,dict) or set(r)!={"aligned_schema","observed_at"}:raise ValueError("Invalid catalog")
            return r
        except Exception:
            self.closed=True
            raise StoreUnavailable("Private aligned catalog unavailable") from None


def run(request,sha,source_dir,*,api,transport_factory,request_loader,clock=now,sleep=time.sleep):
    """Return aggregate only. All raw outcomes discarded after acknowledgement."""
    try:
        if not isinstance(request,dict) or not request.get("aligned_game_id"):return report("HOLD_EXPLICIT_REQUEST")
        def guard():return request_loader(clock())==request
        if not guard():return report("HOLD_EXPLICIT_REQUEST")
        git=wait_for_probe(api,sha,guard,clock=clock,sleep=sleep)
        if git is None:return report("HOLD_SAME_COMMIT_REST_PROOF")
        def still_authorized():
            return guard() and head(api)==sha and rest_verified(git["rest_proof"],clock(),sha)
        if not still_authorized():return report("HOLD_EXPLICIT_REQUEST")
        sources=read_sources(source_dir)
        transport=transport_factory()
        catalog=Catalog(transport,still_authorized)
        def checked_factory():
            if not still_authorized():raise StoreUnavailable("Request expired")
            return transport
        def gated_api(path):
            # The publication operator rechecks the branch immediately before
            # its write; also revalidate this exact request at each gate call.
            if not guard():raise StoreUnavailable("Request expired")
            return api(path)
        summary,_=capture_and_publish(*sources,request["aligned_game_id"],api=gated_api,
            catalog_loader=catalog,transport_factory=checked_factory,clock=clock)
        return {**summary,"catalog_rest_reads":catalog.calls}
    except Exception:
        return report("HOLD_PRIVATE_RUNNER")


def main():
    try:
        request=current_request(now());sha=os.environ.get("GITHUB_SHA","")
        def transport():return ReceiptTransport(PROJECT_URL,os.environ.get("SUPABASE_SERVICE_ROLE_KEY",""))
        result=run(request,sha,"production-feed/data",api=gh_api,transport_factory=transport,request_loader=current_request)
    except Exception:result=report("HOLD_PRIVATE_RUNNER")
    print("NBA_V2_LIVE_ALIGNED_CAPTURE",json.dumps(result,separators=(",",":"),allow_nan=False))
    if result["status"]!="PRIVATE_ALIGNED_PUBLICATION_VERIFIED":raise SystemExit(1)


if __name__=="__main__":main()
