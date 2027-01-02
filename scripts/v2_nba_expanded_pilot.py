"""Opt-in private expanded capture + aligned research; never a scheduled job.

Caller authenticates the raw provider snapshot and independent settlement scope.
The session must verify the hosted schema and recent REST recovery first.
Only the expanded prop pairs are archived; exact game quotes still use their
existing independent research and settlement gates. No new odds or AI calls.
"""
from copy import deepcopy
from datetime import datetime, timezone
from scripts.v2_nba_expanded_capture import EXPANDED, ExpandedCaptureSession
from scripts.v2_nba_prop_markets import SUPPORTED_PROP_MARKETS
from scripts.v2_nba_slot_coverage import coverage
from scripts.v2_nba_dashboard_report import build_report
from scripts.v2_nba_expanded_slot import ExpandedSlot
from scripts.propline_provider import stamp
from scripts.v2_nba_prop_parlay_pipeline import run_prop_parlays


def run_expanded_pilot(session,board,captured_at,capture_id,*,verified_settlement,
                       evidence,game_receipt=None,game_publication=None,legs=2,
                       kind="SGP",ticket_quotes=(),clock=lambda:datetime.now(timezone.utc)):
    if not isinstance(session,ExpandedCaptureSession):
        raise ValueError("Verified expanded session required")
    snapshot=deepcopy(board)
    result=session.publish(snapshot,captured_at,capture_id)
    if result["capture_status"]!="PRIVATE_EXPANDED_CAPTURE_VERIFIED":
        return {"status":"RESEARCH_ONLY","storage":result,"research":None,
                "provider_requests":0,"plays":[],"promotion":False}
    research=run_prop_parlays(snapshot,captured_at,capture_id,
        verified_settlement=verified_settlement,evidence=evidence,game_receipt=game_receipt,
        game_publication=game_publication,legs=legs,kind=kind,prop_markets=EXPANDED,
        expanded_archive=session.verified_receipt(),ticket_quotes=ticket_quotes,clock=clock)
    return {"status":"RESEARCH_ONLY","storage":result,"research":research,
            "provider_requests":0,"plays":[],"promotion":False}


def run_verified_slot_pilot(slot,*,verified_settlement,evidence,game_receipt=None,
                            game_publication=None,legs=2,kind="SGP",ticket_quotes=(),
                            clock=lambda:datetime.now(timezone.utc)):
    """Research the exact verified replacement snapshot without another write.

    The captured receipt binds the original bytes and chronology; the existing
    research engine still independently holds missing settlement and aligned
    evidence. No AI call, provider call, new receipt, or production promotion.
    """
    if not isinstance(slot,ExpandedSlot):
        raise ValueError("Verified expanded slot required")
    snapshot,archive=slot.verified_snapshot()
    captured_at=stamp(archive["captured_at"])
    capture_id=archive["capture_id"]
    now=clock()
    coverage_report=coverage(snapshot,archive,now)
    research=run_prop_parlays(snapshot,captured_at,capture_id,
        verified_settlement=verified_settlement,evidence=evidence,game_receipt=game_receipt,
        game_publication=game_publication,legs=legs,kind=kind,prop_markets=SUPPORTED_PROP_MARKETS,
        expanded_archive=archive,ticket_quotes=ticket_quotes,include_private_feed=True,include_game_tickets=True,clock=clock)
    result={"status":"RESEARCH_ONLY","capture_status":"PRIVATE_EXPANDED_CAPTURE_VERIFIED",
            "research":research,"coverage":coverage_report,"provider_requests":0,"db_requests":0,"plays":[],"promotion":False}
    # Public-safe projection only. Nothing is published automatically.
    result["dashboard_report"]=build_report(result,reported_at=now)
    return result
