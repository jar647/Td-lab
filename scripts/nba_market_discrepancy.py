"""Offline NBA research only; private JSON input, aggregate output, no promotion.

Input snapshots must be immutable, verified main-line two-sided provider
captures, normalized to canonical event/player IDs. Use UTC epoch seconds.
An absent/unknown book must never be inferred to be Hard Rock. The capture
adapter must verify source identity, market and both sides before exporting.
"""
from collections import defaultdict
from dataclasses import dataclass
import argparse
import json
import math
import statistics

MAX_AGE = 900
MIN_BOOKS = 2
MIN_EV = .02  # fixed research hypothesis, not a validated threshold
MARKETS = frozenset({
    "player_points", "player_rebounds", "player_assists",
    "player_points_rebounds_assists", "player_points_rebounds",
    "player_points_assists", "player_rebounds_assists", "player_threes",
    "player_blocks", "player_steals", "player_blocks_steals",
})

def implied(price):
    if type(price) is not int or not 100 <= abs(price) <= 100000:
        raise ValueError("invalid American odds")
    return 100 / (100 + price) if price > 0 else -price / (100 - price)

@dataclass(frozen=True)
class Pair:
    sport: str
    event: str
    player: str
    market: str
    book: str
    line: float
    over: int
    under: int
    observed: int
    available: int
    tipoff: int
    main: bool

    @property
    def key(self):
        return self.event, self.player, self.market, self.tipoff

    @property
    def prob(self):
        o, u = implied(self.over), implied(self.under)
        return o / (o + u)

    def valid(self, books):
        try:
            return (
                self.sport == "basketball_nba" and self.main is True
                and self.book in books and self.market in MARKETS
                and all(isinstance(x, str) and x.strip() for x in (self.event, self.player))
                and type(self.line) in (int, float) and math.isfinite(self.line) and self.line >= 0
                and all(type(x) is int for x in (self.observed, self.available, self.tipoff))
                and 0 < self.observed <= self.available < self.tipoff
                and self.available - self.observed <= MAX_AGE
                and implied(self.over) + implied(self.under) >= 1 - 1e-12
            )
        except (ValueError, TypeError):
            return False

def _latest(rows, t):
    # A conflicting simultaneous capture is ambiguous, not an invitation to
    # pick the most favorable quote. Future observations never resolve it.
    rows = [r for r in rows if r.available <= t and r.observed <= t
            and t - r.observed <= MAX_AGE]
    if not rows:
        return None
    last = max(r.observed for r in rows)
    latest = [r for r in rows if r.observed == last]
    if len({(r.line, r.over, r.under) for r in latest}) != 1:
        return None
    return min(latest, key=lambda r: r.available)

def choose(pairs, target, references, start, as_of):
    """One earliest research decision per event/player/market, no outcomes."""
    refs = set(references) - {target}
    if not target or "" in refs:
        raise ValueError("explicit known book identifiers required")
    groups = defaultdict(list)
    for r in pairs:
        if r.valid(refs | {target}) and r.available < as_of:
            groups[r.key].append(r)
    decisions = []
    covered = 0
    for key, group in sorted(groups.items()):
        by_book = defaultdict(list)
        for r in group:
            by_book[r.book].append(r)
        for t in sorted({r.available for r in group if r.book == target}):
            if t < start:
                continue
            entry = _latest(by_book[target], t)
            if entry is None or entry.available != t:
                continue
            peers = [_latest(by_book[b], t) for b in sorted(refs)]
            peers = [p for p in peers if p is not None and p.line == entry.line]
            if len(peers) < MIN_BOOKS:
                continue
            covered += 1
            p = statistics.median(q.prob for q in peers)
            # Conditional on non-push; exact same contract only.
            edges = [(p / implied(entry.over) - 1, "over", entry.over),
                     ((1-p) / implied(entry.under) - 1, "under", entry.under)]
            ev, side, price = max(edges)
            if ev >= MIN_EV:
                decisions.append((entry, t, side, price))
                break
    return decisions, covered

def evaluate(pairs, results, target, references, start, as_of):
    """Results are unique final grades: key fields, actual, resolved epoch.
    Join only AFTER selection. Missing grades/closing pairs remain missing.
    """
    choices, covered = choose(pairs, target, references, start, as_of)
    actuals = defaultdict(set)
    for r in results:
        key = tuple(r[k] for k in ("event", "player", "market", "tipoff"))
        actual = r["actual"]
        if (r.get("sport") == "basketball_nba" and type(actual) in (float, int)
            and math.isfinite(actual) and actual >= 0
            and key[-1] <= r["resolved"] < as_of):
            actuals[key].add(actual)
    nets, fair_nets, clv, line_clv = [], [], [], []
    games = set()
    for q, t, side, price in choices:
        games.add(q.event)
        values = actuals.get(q.key, set())
        if len(values) == 1:
            actual = next(iter(values))
            prob = q.prob if side == "over" else 1-q.prob
            win = actual > q.line if side == "over" else actual < q.line
            nets.append(0 if actual == q.line else (1/implied(price)-1 if win else -1))
            fair_nets.append(0 if actual == q.line else (1/prob-1 if win else -1))
        if q.tipoff >= as_of:
            continue
        closing = _latest([p for p in pairs if p.key == q.key and p.book == target
                           and p.valid({target})], q.tipoff-1)
        if closing is None or closing.observed <= q.observed or closing.available <= t:
            continue
        line_clv.append((closing.line-q.line) * (1 if side == "over" else -1))
        if closing.line == q.line:
            fair = closing.prob if side == "over" else 1-closing.prob
            clv.append(fair-implied(price))
    mean = lambda xs: statistics.mean(xs) if xs else None
    return {"status": "RESEARCH_ONLY", "promote": False,
            "covered_decision_checks": covered, "decisions": len(choices), "games": len(games),
            "settled": len(nets), "wins": sum(n>0 for n in nets),
            "losses": sum(n<0 for n in nets), "pushes": sum(n==0 for n in nets),
            "return_per_unit": mean(nets), "no_vig_counterfactual_return_per_unit": mean(fair_nets),
            "line_clv_count": len(line_clv), "mean_line_clv": mean(line_clv),
            "exact_line_price_clv_count": len(clv), "mean_fair_price_clv": mean(clv)}

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("private_json")
    p.add_argument("--target", required=True)
    p.add_argument("--references", nargs="+", required=True)
    p.add_argument("--start", required=True, type=int)
    p.add_argument("--as-of", required=True, type=int)
    args = p.parse_args()
    if args.start >= args.as_of:
        p.error("start must precede as-of")
    with open(args.private_json, encoding="utf-8") as f:
        data = json.load(f)
    print(json.dumps(evaluate([Pair(**r) for r in data["pairs"]], data["results"],
                              args.target, args.references, args.start, args.as_of), indent=2))

if __name__ == "__main__":
    main()
