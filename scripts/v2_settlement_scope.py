"""Explicit, time-bounded, two-sided settlement approval for private research.

Only an independent rules audit may create approvals. A matching line, book
label, promotion, or generic settlement string is not proof. No real book is
approved here. A two-way de-vig calculation requires both sides to have the
same action/void conditions; differing conditions cannot be combined.
"""
from dataclasses import dataclass
from datetime import datetime
from scripts.nba_crossbook_coverage_probe import BOOKS, MARKETS
from scripts.v2_nba_prop_markets import SUPPORTED_PROP_MARKETS
from scripts.v2_market_contracts import aware

# Full game two-sided markets share the same explicit settlement proof gate.
# For team markets, over_rule/under_rule represent first/second side terms.
GAME_MARKETS = ('h2h', 'spreads', 'totals')


@dataclass(frozen=True)
class PairRule:
    book: str
    market: str
    jurisdiction: str
    source: str
    over_rule: str
    under_rule: str
    reviewed_at: datetime
    valid_until: datetime


@dataclass(frozen=True)
class SettlementScope:
    # Fingerprint of independently verified full settlement semantics, not
    # merely the market name. Must cover both action and grading conditions.
    rule_id: str
    rules: tuple[PairRule, ...]

    def approved(self, now):
        if (not aware(now) or not isinstance(self.rule_id,str)
            or not self.rule_id.strip() or type(self.rules) is not tuple):
            raise ValueError("Unverified settlement scope")
        seen = set()
        approved = set()
        for rule in self.rules:
            if (not isinstance(rule,PairRule) or rule.book not in BOOKS
                or rule.market not in (*SUPPORTED_PROP_MARKETS, *GAME_MARKETS)):
                raise ValueError("Invalid settlement evidence")
            key = (rule.book,rule.market)
            if key in seen:
                raise ValueError("Ambiguous settlement evidence")
            seen.add(key)
            if (not all(isinstance(s,str) and s.strip() for s in
                    (rule.source,rule.jurisdiction,rule.over_rule,rule.under_rule))
                or not aware(rule.reviewed_at) or not aware(rule.valid_until)
                or not rule.reviewed_at<=now<rule.valid_until):
                continue
            if rule.over_rule==rule.under_rule==self.rule_id:
                approved.add(key)
        # No research comparison without a separately approved target market.
        return frozenset((book,market) for book,market in approved
                         if ("hardrock",market) in approved)
