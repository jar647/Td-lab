"""Explicit, time-bounded, two-sided settlement approval for private research.

Only an independent rules audit may create approvals. A matching line, book
label, promotion, or generic settlement string is not proof. No real book is
approved here. A two-way de-vig calculation requires both sides to have the
same action/void conditions; differing conditions cannot be combined.
"""
from dataclasses import dataclass
from datetime import datetime
import hashlib
import json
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
    # Stable identity of the independently reviewed scope. Where individual
    # markets have different semantics, bind each to its own target rule ID.
    # Contract.market + this scope ID identify the comparison namespace.
    rule_id: str
    rules: tuple[PairRule, ...]
    market_rules: tuple[tuple[str, str], ...] | None = None

    def fingerprints(self):
        """Explicit market fingerprints never fall back to another market.

        The original single-rule form remains compatible with already scoped
        callers. A real mixed-market audit should specify the target rule for
        each market independently; an empty explicit scope approves nothing.
        """
        if not isinstance(self.rule_id,str) or not self.rule_id.strip():
            raise ValueError("Invalid settlement scope ID")
        if self.market_rules is None:
            return {m:self.rule_id for m in (*SUPPORTED_PROP_MARKETS,*GAME_MARKETS)}
        if type(self.market_rules) is not tuple:
            raise ValueError("Invalid market-rule map")
        mapped={}
        for entry in self.market_rules:
            if (type(entry) is not tuple or len(entry)!=2 or entry[0] not in (*SUPPORTED_PROP_MARKETS,*GAME_MARKETS)
                or entry[0] in mapped or not isinstance(entry[1],str) or not entry[1].strip()):
                raise ValueError("Invalid or ambiguous market rule")
            mapped[entry[0]]=entry[1]
        return mapped

    def comparison_id(self):
        """Bind the immutable market map to the contract comparison ID.

        Changing the target fingerprint of one market cannot silently reuse
        a previously identified comparison namespace or ticket contract.
        """
        mapped=self.fingerprints()
        if self.market_rules is None:return self.rule_id
        raw=json.dumps([self.rule_id,sorted(mapped.items())],ensure_ascii=False,separators=(",",":")).encode()
        return self.rule_id+":"+hashlib.sha256(raw).hexdigest()

    def approved(self, now):
        if (not aware(now) or not isinstance(self.rule_id,str)
            or not self.rule_id.strip() or type(self.rules) is not tuple):
            raise ValueError("Unverified settlement scope")
        fingerprints=self.fingerprints()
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
            # Both sides must use the same action and grading rules as the
            # independently reviewed target market. An injury void on one
            # side (or a different correction/abandonment rule) is not a pair.
            if rule.market in fingerprints and rule.over_rule==rule.under_rule==fingerprints[rule.market]:
                approved.add(key)
        # No research comparison without a separately approved target market.
        return frozenset((book,market) for book,market in approved
                         if ("hardrock",market) in approved)
