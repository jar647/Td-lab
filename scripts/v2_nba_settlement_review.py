"""Operator-reviewed settlement scope. No comparable market is approved yet.

Do not convert the coverage counts or similar market names to an approval.
See docs/v2_nba_settlement_review.md for the actual sources and gaps.
"""
from scripts.v2_settlement_scope import SettlementScope

def reviewed_scope(now):
    return SettlementScope("nba-settlement-review-2027-01-02",(),())
