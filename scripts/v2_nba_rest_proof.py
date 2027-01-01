"""Shared freshness check for authenticated GitHub REST proof metadata."""
from datetime import timedelta
import re
from scripts.v2_market_contracts import aware
from scripts.nba_crossbook_coverage_probe import stamp

def rest_verified(proof,now,head_sha=None):
    completed=stamp(proof.get("proof_completed_at")) if isinstance(proof,dict) else None
    if not aware(now) or completed is None or not timedelta(0)<=now-completed<=timedelta(minutes=15):
        return False
    return (isinstance(proof,dict) and proof.get("status")=="RECENT_REST_PROBE_VERIFIED"
        and proof.get("authorized") is True and type(proof.get("proof_run_id")) is int
        and proof["proof_run_id"]>0 and type(proof.get("db_requests")) is int and proof["db_requests"]==0
        and isinstance(proof.get("proof_head_sha"),str) and re.fullmatch(r"[a-f0-9]{40}",proof["proof_head_sha"]) is not None
        and (head_sha is None or proof["proof_head_sha"]==head_sha)
        and proof.get("promotion") is False)

