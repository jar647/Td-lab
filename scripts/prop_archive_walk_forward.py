"""Read-only, retrospective player-market baseline; never publishes private prices.

Input: compact JSONL from research/prop_archive_opening_extract.sql.
The archive's line_type is the closing classification, NOT proof of an
opening main offering. No ROI/CLV or promotion decision from this cohort.
"""
from __future__ import annotations
import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
import heapq
import json
import math

SPORTS = {"basketball_nba": 5, "football_nfl": 3}
GRID = (0.0, 0.25, 0.5, 0.75, 1.0)
MIN_TRAIN_GAMES, MIN_TRAIN_ROWS = 10, 50
DEFAULT_TEST_FROM = "2026-12-14T00:00:00+00:00"
DEFAULT_AS_OF = "2026-12-30T00:00:00+00:00"

def epoch(value):
    t = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if t.tzinfo is None:
        raise ValueError("Explicit timezone required")
    return t.timestamp()

def finite(x):
    return type(x) in (int, float) and math.isfinite(x)

def valid_odds(x):
    return type(x) is int and 100 <= abs(x) <= 100000

def implied(x):
    if not valid_odds(x):
        raise ValueError("Invalid price")
    return abs(x)/(abs(x)+100) if x < 0 else 100/(100+x)

def blend(market, independent, weight):
    # Log-odds blend; endpoints deliberately preserve exact source probability.
    if weight == 1:
        return market
    if weight == 0:
        return independent
    logit = lambda x: math.log(max(1e-9, min(1-1e-9, x))/(1-max(1e-9, min(1-1e-9, x))))
    z = weight*logit(market)+(1-weight)*logit(independent)
    return 1/(1+math.exp(-z))

@dataclass(frozen=True)
class Row:
    sport: str
    game: str
    kickoff: int
    market: str
    player: str
    actual: float
    resolved: int
    line: float | None
    over: int | None
    under: int | None
    captured: int | None
    forecast: int | None

    @property
    def key(self):
        return self.sport, self.game, self.market, self.player

    @property
    def history_key(self):
        return self.sport, self.market, self.player

    @property
    def priced(self):
        return (finite(self.line) and self.line >= 0 and valid_odds(self.over)
                and valid_odds(self.under) and finite(self.forecast) and finite(self.captured)
                and self.forecast <= self.captured < self.kickoff
                and self.captured-self.forecast <= 120)

def parse_rows(raw_rows, as_of):
    groups = defaultdict(list)
    counts = Counter()
    for raw in raw_rows:
        try:
            row = Row(*raw)
        except (TypeError, ValueError):
            counts["invalid_rows"] += 1
            continue
        if (row.sport not in SPORTS or not all(isinstance(x,str) and x for x in
                (row.game,row.market,row.player)) or not row.market.startswith("player_")
                or row.market in ("player_anytime_td","player_1st_td")
                or not all(finite(x) for x in (row.kickoff,row.resolved,row.actual))
                or row.actual < 0 or not row.kickoff < row.resolved < as_of):
            counts["invalid_rows"] += 1
            continue
        groups[row.key].append(row)
    rows = []
    for group in groups.values():
        if len(group) != 1:
            counts["duplicate_rows_rejected"] += len(group)
            continue
        rows.append(group[0])
    return rows, counts

def historical_prediction(row, history):
    prior = [p.actual for p in history
             if p.game != row.game and p.kickoff < row.kickoff and p.resolved < row.forecast]
    if len(prior) < SPORTS[row.sport]:
        return None
    wins = sum(x > row.line for x in prior)
    losses = sum(x < row.line for x in prior)
    if wins + losses < SPORTS[row.sport]:
        return None
    # All prior available appearances, not a recent streak. A fixed Jeffreys
    # prior smooths small samples; no fitting on the scored game.
    return {"p": (wins+0.5)/(wins+losses+1), "n": len(prior),
            "mean": sum(prior)/len(prior)}

def score_predictions(rows):
    if not rows:
        return None
    by_game = defaultdict(list)
    for row in rows:
        by_game[row["game"]].append(row)
    out = {}
    for label in ("market", "independent", "blend"):
        error = lambda r: (r[label]-r["y"])**2
        loss = lambda r: -math.log(max(1e-12, r[label] if r["y"] else 1-r[label]))
        out[label] = {
            "brier": round(sum(error(r) for r in rows)/len(rows), 6),
            "game_balanced_brier": round(sum(sum(error(r) for r in g)/len(g) for g in by_game.values())/len(by_game), 6),
            "log_loss": round(sum(loss(r) for r in rows)/len(rows), 6),
        }
    return {"rows":len(rows),"games":len(by_game),"metrics":out}

class Fit:
    """Only settled, earlier-game predictions enter the expanding fit."""
    def __init__(self):
        self.pending = []
        self.serial = 0
        self.games = defaultdict(lambda: [0, [0.0]*len(GRID)])
        self.n = 0

    def enqueue(self, row, prediction):
        if row.actual == row.line:
            return
        self.serial += 1
        y = int(row.actual > row.line)
        errors = [(blend(prediction["market"],prediction["independent"],w)-y)**2 for w in GRID]
        heapq.heappush(self.pending,(row.resolved,self.serial,row.kickoff,row.game,errors))

    def weight(self, cutoff, kickoff):
        held = []
        while self.pending and self.pending[0][0] < cutoff:
            settled, serial, start, game, errors = heapq.heappop(self.pending)
            if start >= kickoff:
                held.append((settled,serial,start,game,errors))
                continue
            count, sums = self.games[game]
            self.games[game] = [count+1,[x+y for x,y in zip(sums,errors)]]
            self.n += 1
        for item in held:
            heapq.heappush(self.pending,item)
        if len(self.games)<MIN_TRAIN_GAMES or self.n<MIN_TRAIN_ROWS:
            return None
        losses = [sum(sums[i]/count for count,sums in self.games.values()) for i in range(len(GRID))]
        return GRID[min(range(len(GRID)),key=lambda i:(losses[i],-GRID[i]))]

def evaluate(raw_rows, test_from, as_of):
    rows, rejected = parse_rows(raw_rows,as_of)
    histories = defaultdict(list)
    for row in rows:
        histories[row.history_key].append(row)
    coverage = defaultdict(Counter)
    scored = defaultdict(list)
    fits = defaultdict(Fit)
    for row in rows:
        coverage[row.sport]["actual_player_game_markets"] += 1
        if row.priced:
            coverage[row.sport]["paired_opening_records"] += 1
    # Sort by pregame forecast time, not by hindsight settlement time.
    for row in sorted((r for r in rows if r.priced),key=lambda r:(r.forecast,r.kickoff,r.game,r.market,r.player)):
        c = coverage[row.sport]
        empirical = historical_prediction(row,histories[row.history_key])
        if empirical is None:
            c["insufficient_prior_appearances"] += 1
            continue
        pa,pb = implied(row.over),implied(row.under)
        pred = {"market":pa/(pa+pb),"independent":empirical["p"]}
        fit = fits[row.sport]
        weight = fit.weight(row.forecast,row.kickoff)
        # Freeze the prediction before registering its later outcome.
        is_test = row.forecast >= test_from and row.kickoff < as_of
        if row.actual == row.line:
            c["push_excluded_from_conditional_brier"] += 1
        elif is_test and weight is None:
            c["test_rows_without_training_coverage"] += 1
        elif is_test:
            pred.update(blend=blend(pred["market"],pred["independent"],weight),
                        y=int(row.actual>row.line),game=row.game,market_name=row.market,
                        weight=weight,history_n=empirical["n"],
                        abs_error=abs(empirical["mean"]-row.actual))
            scored[row.sport].append(pred)
        fit.enqueue(row,pred)
    out = {}
    for sport in SPORTS:
        group = scored[sport]
        markets = defaultdict(list)
        for row in group:
            markets[row["market_name"]].append(row)
        out[sport] = {"coverage":dict(coverage[sport]),"test":score_predictions(group),
                      "test_by_market":{k:score_predictions(v) for k,v in sorted(markets.items())},
                      "blend_weight_counts":dict(Counter(str(r["weight"]) for r in group)),
                      "average_prior_appearances":round(sum(r["history_n"] for r in group)/len(group),2) if group else None,
                      "independent_mean_mae":round(sum(r["abs_error"] for r in group)/len(group),4) if group else None}
    return {"status":"RETROSPECTIVE_DIAGNOSTIC_ONLY","promote":False,"counts_toward_live_forward":False,
            "test_from":datetime.fromtimestamp(test_from,timezone.utc).isoformat(),
            "as_of":datetime.fromtimestamp(as_of,timezone.utc).isoformat(),
            "rejected":dict(rejected),"sports":out,
            "limitations":["Archive begins after season start; not full-season player logs.",
                           "Player names are provider identities, not verified stable player IDs.",
                           "Closing-main classification is not proof of main status at opening.",
                           "Quote times within two minutes are not proof of simultaneous execution.",
                           "Archive is offer-conditioned; no current model comparison on the identical opening cohort.",
                           "Retrospective diagnostic, not a prospective locked holdout or proof of profitable betting."]}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("archive_jsonl")
    p.add_argument("--test-from",default=DEFAULT_TEST_FROM)
    p.add_argument("--as-of",default=DEFAULT_AS_OF)
    args=p.parse_args()
    test_from,as_of=epoch(args.test_from),epoch(args.as_of)
    if test_from>=as_of:
        p.error("test-from must precede as-of")
    with open(args.archive_jsonl,encoding="utf-8") as f:
        report=evaluate((json.loads(line) for line in f if line.strip()),test_from,as_of)
    print(json.dumps(report,indent=2,sort_keys=True))

if __name__=="__main__":
    main()
