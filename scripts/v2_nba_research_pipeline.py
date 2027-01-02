"""One private NBA snapshot -> research slate -> optional restricted AI review.

No odds fetch, storage, publication, or promotion. Caller holds the actual
capture and independently verified settlement equivalence; this module does
not establish provider provenance, authenticate receipts, or allocate shared
quotas. Input and results must stay in the private execution boundary.
"""
from copy import deepcopy
from collections import Counter
from datetime import datetime, timezone, timedelta

from scripts.nba_crossbook_capture import normalize
from scripts.nba_crossbook_coverage_probe import SPORT, stamp
from scripts.v2_market_contracts import aware
from scripts.v2_nba_pair_adapter import normalize_pairs
from scripts.v2_game_pairs import normalize as normalize_game_pairs
from scripts.v2_nba_ai_context import review_capture
from scripts.v2_slate import analyze
from scripts.v2_settlement_scope import SettlementScope, GAME_MARKETS
from scripts.v2_nba_prop_markets import CORE_PROP_MARKETS, selected_prop_markets
from scripts.v2_nba_expanded_capture import EXPANDED, bind_archive

MAX_CAPTURE_AGE = timedelta(minutes=5)


def run_capture(board, captured_at, receipt_id, *, verified_settlement,
                context=None, rosters=None, budget=None, reviewer=None, prop_markets=CORE_PROP_MARKETS, expanded_archive=None,
                clock=lambda: datetime.now(timezone.utc)):
    """Evaluate only the supplied raw snapshot, never a caller-supplied slate.

    AI is opt-in, with an explicit local budget; no defaults that spend quota.
    A blocked capture is distinct from a valid slate without candidates.
    """
    now = clock()
    out = {"status": "RESEARCH_ONLY", "capture_status": "BLOCKED",
           "reason": None, "pairs": 0, "fresh_pairs": 0,
           "prop_pairs": 0, "game_pairs": 0, "fresh_game_pairs": 0,
           "game_ai_status": "NOT_RUN",
           "settlement_excluded_pairs": 0,
           "normalization_rejected": {}, "slate": None,
           "ai_status": "NOT_RUN", "ai_review": None, "plays": []}

    def blocked(reason):
        return {**out, "reason": reason}

    try:
        selected=selected_prop_markets(prop_markets)
    except ValueError:
        return blocked("INVALID_PROP_MARKET_SELECTION")
    out["prop_market_coverage"]={m:{"paired":0,"settlement_approved":0,"fresh":0,"candidate_sides":0} for m in selected}
    if not aware(now) or not aware(captured_at) or not timedelta(0) <= now-captured_at <= MAX_CAPTURE_AGE:
        return blocked("CAPTURE_TIME_INVALID_OR_STALE")
    if not isinstance(receipt_id, str) or not receipt_id.strip():
        return blocked("CAPTURE_ID_REQUIRED")
    if not isinstance(verified_settlement, SettlementScope):
        return blocked("SETTLEMENT_UNVERIFIED")
    try:
        approved = verified_settlement.approved(now)
        comparison_id=verified_settlement.comparison_id()
    except ValueError:
        return blocked("SETTLEMENT_UNVERIFIED")
    if not approved:
        return blocked("SETTLEMENT_UNVERIFIED")
    if not isinstance(board, list):
        return blocked("INVALID_BOARD")
    # Snapshot once; reviewer callbacks cannot change the original inputs
    # during a review or supply their own research candidates.
    board = deepcopy(board)
    if any(not isinstance(e, dict) or e.get("sport_key") != SPORT for e in board):
        return blocked("INVALID_OR_NON_NBA_EVENT")
    event_ids = [str(e.get("id", "")) for e in board]
    if any(not e.isdigit() for e in event_ids) or len(set(event_ids)) != len(event_ids):
        return blocked("INVALID_OR_AMBIGUOUS_EVENT")
    if expanded_archive is not None and not set(selected).intersection(EXPANDED):
        return blocked("EXPANDED_ARCHIVE_SCOPE_MISMATCH")
    try:
        rows, rejected = normalize(board, captured_at, receipt_id, prop_markets=selected)
        if expanded_archive is not None:
            try:
                archived=bind_archive(board,captured_at,receipt_id,expanded_archive,now)
            except (ValueError,TypeError,KeyError,AttributeError,OverflowError):
                return blocked("EXPANDED_ARCHIVE_UNVERIFIED")
            # bind_archive verifies the digest of the *entire* original
            # provider board. Keep the selected core rows normalized from
            # those exact bytes; use only authenticated archive rows for
            # expanded markets. Never confuse core normalization with an
            # independent readback of stored core database rows.
            core_rows=[r for r in rows if r["market"] in CORE_PROP_MARKETS]
            expanded_rows=[r for r in archived if r["market"] in selected]
            rows=core_rows+expanded_rows
            out["expanded_archive_status"]="EXACT_EXPANDED_SNAPSHOT_VERIFIED"
            out["archived_expanded_pairs"]=len(expanded_rows)
        for m,n in Counter(r['market'] for r in rows).items():out['prop_market_coverage'][m]['paired']=n
        # Match the existing NBA capture window, without pulling another board.
        game_board = [e for e in board if (tip := stamp(e.get("commence_time")))
                      and captured_at+timedelta(minutes=2)<tip<=captured_at+timedelta(hours=24)]
        game_quotes = normalize_game_pairs(game_board, captured_at, comparison_id)
        if len(game_quotes)%2:
            raise ValueError("Incomplete game quote pair")
        out.update(pairs=len(rows)+len(game_quotes)//2, prop_pairs=len(rows),
                   game_pairs=len(game_quotes)//2, normalization_rejected=rejected)
        if not out["pairs"]:
            return blocked("NO_CONFIRMED_PAIRS")
        eligible = [r for r in rows if (r["book"], r["market"]) in approved]
        for m,n in Counter(r['market'] for r in eligible).items():out['prop_market_coverage'][m]['settlement_approved']=n
        eligible_game = [q for q in game_quotes if (q.book,q.contract.market) in approved]
        out["settlement_excluded_pairs"] = len(rows)-len(eligible)+(len(game_quotes)-len(eligible_game))//2
        if not eligible and not eligible_game:
            return blocked("NO_SETTLEMENT_APPROVED_PAIRS")
        quotes = (normalize_pairs(eligible, now, comparison_id, prop_markets=selected) if eligible else [])+eligible_game
    except (ValueError, TypeError, AttributeError, KeyError, OverflowError):
        return blocked("INVALID_CAPTURE_DATA")

    # The archival receipt accepts older pairs; the research gate never does.
    quotes = [q for q in quotes if now < q.start and timedelta(0) <= now-q.observed <= MAX_CAPTURE_AGE]
    out["fresh_pairs"] = len(quotes)//2
    out["fresh_game_pairs"] = sum(q.contract.market in GAME_MARKETS for q in quotes)//2
    for m,n in Counter(q.contract.market for q in quotes if q.contract.market in selected).items():out["prop_market_coverage"][m]["fresh"]=n//2
    if not quotes:
        return blocked("NO_FRESH_PAIRS")
    slate = analyze(quotes, now)
    out.update(capture_status="ANALYZED", slate=slate)
    for m,n in Counter(r["contract"].market for r in slate["research_candidates"] if r["contract"].market in selected).items():out["prop_market_coverage"][m]["candidate_sides"]=n
    game_candidates = [r for r in slate["research_candidates"] if r["contract"].market in GAME_MARKETS]
    if reviewer is None:
        out["ai_status"] = "DISABLED"
        if game_candidates: out["game_ai_status"] = "DISABLED"
        return out
    if not slate["research_candidates"]:
        out["ai_status"] = "NO_CANDIDATES"
        return out
    if budget is None:
        out["ai_status"] = "BUDGET_REQUIRED"
        if game_candidates: out["game_ai_status"] = "BUDGET_REQUIRED"
        return out
    # Never spend a review request after the approval window has expired.
    def scoped_reviewer(model, categories):
        if verified_settlement.approved(clock()) != approved:
            raise ValueError("Settlement scope changed or expired")
        return reviewer(model, categories)

    # Source snapshots are also held private and cannot be changed by callbacks.
    try:
        review = review_capture(slate, budget, board, captured_at,
                                deepcopy(context), deepcopy(rosters), scoped_reviewer,
                                verified_settlement=comparison_id, clock=clock, prop_markets=selected)
    except (ValueError, AttributeError, TypeError):
        out["ai_status"] = "BLOCKED"
        if game_candidates: out["game_ai_status"] = "BLOCKED"
        return out
    out.update(ai_status="REVIEW_QUEUE_PROCESSED", ai_review=review)
    if game_candidates:
        reviewed_games = [r for r in review["reviewed"] if r["contract"].market in GAME_MARKETS]
        out["game_ai_status"] = "REVIEW_QUEUE_PROCESSED" if reviewed_games else "DEFERRED"
    return out
