"""Disabled-by-default replacement for one already-due NBA capture slot.

No CLI, scheduler, fallback request or production promotion. The caller must
supply authenticated readiness and provider entitlement evidence privately.
"""
from copy import deepcopy
from datetime import timedelta
from math import ceil
from uuid import uuid4

from scripts import nba_crossbook_capture as core
from scripts.v2_nba_expanded_capture import ExpandedCaptureSession
from scripts.v2_nba_prop_markets import SUPPORTED_PROP_MARKETS
from scripts.v2_nba_release_readiness import readiness, quota_readiness, RESERVE
from scripts.propline_provider import ProviderUnavailable
from scripts.propline_store import StoreUnavailable

MARKETS=SUPPORTED_PROP_MARKETS
QUERY={"bookmakers":",".join(core.BOOKS),"markets":",".join(MARKETS),
       "max_age":core.MAX_AGE,"line_type":"main"}
PATH="/sports/"+core.SPORT+"/odds"

def authorized(evidence,now,*,lease_metadata=None):
    """Recompute gates; require explicit one-unit cost for the exact query."""
    if not isinstance(evidence,dict):
        return None
    try:
        inputs=dict(evidence["readiness_inputs"])
        if lease_metadata is not None:
            # The server metadata read under the shared writer lease is more
            # authoritative than an earlier operator snapshot.
            inputs["metadata"]=lease_metadata
        if readiness(**inputs,now=now)["status"]!="READY_FOR_PRIVATE_SUPPLIED_SNAPSHOT_PILOT":
            return None
        proof=evidence["provider_entitlement"]
        checked=core.stamp(proof["verified_at"])
        expires=core.stamp(proof["expires_at"])
        if (proof["source"] not in ("provider_documentation","provider_support") or
            not checked or not expires or not checked<=now<expires or
            now-checked>timedelta(days=7) or proof["path"]!=PATH or
            proof["query"]!=QUERY or proof["entitled"] is not True or
            type(proof["core_units"]) is not int or proof["core_units"]!=1 or
            type(proof["expanded_units"]) is not int or proof["expanded_units"]!=1):
            return None
        metadata=inputs["metadata"]
        if quota_readiness(metadata,now)["status"]!="QUOTA_AND_BOARD_VERIFIED":
            return None
        latest=max(metadata["manifests"],key=lambda m:core.stamp(m["fetched_at"]))
        q=latest["quota"]
        if q["remaining"]-1<=ceil(q["limit"]*RESERVE):
            return None
        return deepcopy(q)
    except (KeyError,ValueError,TypeError,AttributeError,OverflowError):
        return None

def accounted(before,after,now):
    """Exact observed one-unit debit; conflicting shared activity holds expansion."""
    return (isinstance(after,dict) and set(after)==set(before) and
            all(type(v) is int for v in after.values()) and
            after["limit"]==before["limit"] and after["reset"]==before["reset"] and
            after["reset"]>now.timestamp() and
            after["used"]==before["used"]+1 and after["remaining"]==before["remaining"]-1 and
            after["remaining"]>ceil(after["limit"]*RESERVE))

class ExpandedSlot:
    def __init__(self,session,authorize):
        if not isinstance(session,ExpandedCaptureSession) or not callable(authorize):
            raise ValueError("Private slot authorization required")
        self.session=session
        self.authorize=authorize
        self.closed=False
        self._board=None
        self._release_sha=None

    def run(self,store,api,clock,*,lease_metadata=None,expected_release_sha=None):
        base={"status":"EXPANDED_SLOT_HELD","provider_requests":0,"promotion":False,
              "stop_provider":True}
        if self.closed:
            return base
        self.closed=True
        # No retries, no second provider call, no prior provider spend in this run.
        if (api.calls!=0 or api.retries!=0 or api.call_cap<1 or not callable(api.renew)
                or self.session.closed):
            return base
        evidence=deepcopy(self.authorize())
        before=authorized(evidence,clock(),lease_metadata=lease_metadata)
        if before is None:
            return base
        inputs=evidence["readiness_inputs"]
        release_sha=inputs.get("head_sha") or inputs.get("release_sha")
        if expected_release_sha is not None and release_sha!=expected_release_sha:
            return {**base,"status":"EXPANDED_RELEASE_MISMATCH"}
        try:
            board=api.get(PATH,**QUERY)
        except ProviderUnavailable:
            return {**base,"status":"EXPANDED_PROVIDER_UNAVAILABLE","provider_requests":api.calls}
        captured=clock()
        receipt=str(uuid4())
        # Preserve the original archive even when expanded accounting/storage fails.
        core_result=core.persist_core(store,board,captured,receipt,provider_requests=api.calls)
        out={**base,"provider_requests":api.calls,"core":core_result}
        if core_result["status"]!="PRIVATE_CAPTURE_VERIFIED":
            return {**out,"status":"CORE_CAPTURE_NOT_VERIFIED"}
        if api.calls!=1 or not accounted(before,api.quota,captured):
            return {**out,"status":"CORE_VERIFIED_EXPANDED_QUOTA_HELD"}
        try:
            expanded=self.session.publish(board,captured,receipt)
        except (StoreUnavailable,ValueError,TypeError,KeyError,AttributeError):
            return {**out,"status":"CORE_VERIFIED_EXPANDED_STORAGE_HELD"}
        if expanded["capture_status"]!="PRIVATE_EXPANDED_CAPTURE_VERIFIED":
            return {**out,"status":"CORE_VERIFIED_EXPANDED_PAIRS_HELD","expanded":expanded}
        self._board=deepcopy(board)
        self._release_sha=release_sha
        return {**out,"status":"PRIVATE_CAPTURE_VERIFIED","expanded":expanded,
                "stop_provider":True}

    def verified_snapshot(self):
        """Same raw board/receipt, private in-memory handoff; never log either."""
        if self._board is None:
            raise StoreUnavailable("Expanded slot not verified")
        return deepcopy(self._board),self.session.verified_receipt()

    def verified_release_sha(self):
        """Bound to the authenticated readiness proof used before this capture."""
        if self._board is None or self._release_sha is None:
            raise StoreUnavailable("Expanded release not verified")
        return self._release_sha
