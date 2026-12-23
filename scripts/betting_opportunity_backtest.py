"""Leak-free A/B/C research harness for player-prop betting opportunity ranking.

This module uses only frozen pregame forecasts, exact recorded prices, and
verified outcomes. It never invents a price, never fills a missing opposite
side, and never fits a parameter on holdout rows.

Labels:
  A = sportsbook no-vig probability alone (same exact main line and close)
  B = independent frozen model probability alone
  C = log-odds blend of A and B, weight fitted on training rows only

All outputs are closing-price research aggregates unless the caller explicitly
evaluates the forward entry-price tables.
"""
from __future__ import annotations

import collections
import datetime as dt
import math
from typing import Any, Iterable

from scripts.propline_price_benchmark import (
    SPORT,
    THRESHOLD,
    candidate_identity,
    first_forecasts,
    market_identity,
    matching_events,
    number,
    player_name,
)
from scripts.propline_provider import MARKETS, stamp, valid_price

MODEL_NAMES = ("A", "B", "C")
CLOSING_MAX_AGE = dt.timedelta(minutes=30)
ENTRY_PAIR_MAX_GAP = dt.timedelta(minutes=2)
BLEND_GRID = tuple(round(i * 0.05, 2) for i in range(21))

MIN_TRAIN_GAMES = 30
MIN_TRAIN_ROWS = 100
MIN_HOLDOUT_GAMES = 10
MIN_HOLDOUT_ROWS = 50
MIN_FORWARD_GAMES = 10
MIN_FORWARD_ROWS = 50


def valid_odds(price: Any) -> bool:
    return isinstance(price, int) and not isinstance(price, bool) and 100 <= abs(price) <= 100000


def implied(price: int) -> float:
    if not valid_odds(price):
        raise ValueError("Invalid American odds")
    return 100.0 / (price + 100.0) if price > 0 else -price / (-price + 100.0)


def decimal_odds(price: int) -> float:
    if not valid_odds(price):
        raise ValueError("Invalid American odds")
    return 1.0 + (price / 100.0 if price > 0 else 100.0 / -price)


def no_vig_pair(price: int, opposite: int) -> dict[str, float]:
    """Remove the two-way bookmaker margin from two valid prices."""
    if not valid_odds(price) or not valid_odds(opposite):
        raise ValueError("Both side prices are required")
    side_implied = implied(price)
    opposite_implied = implied(opposite)
    total = side_implied + opposite_implied
    if not math.isfinite(total) or total <= 0:
        raise ValueError("Invalid market pair")
    return {
        "side_implied": side_implied,
        "opposite_implied": opposite_implied,
        "overround": total - 1.0,
        "no_vig_side": side_implied / total,
        "no_vig_opposite": opposite_implied / total,
    }


def conditional_to_win_loss(p_conditional: float, push_probability: float) -> tuple[float, float, float]:
    """Split a decisive probability into full win, loss and push probabilities."""
    if not number(p_conditional) or not number(push_probability):
        raise ValueError("Invalid probability")
    if not (0.0 <= p_conditional <= 1.0 and 0.0 <= push_probability < 1.0):
        raise ValueError("Probability out of range")
    decisive = 1.0 - push_probability
    win = p_conditional * decisive
    loss = (1.0 - p_conditional) * decisive
    return win, loss, push_probability


def expected_return(p_conditional: float, push_probability: float, american: int) -> float | None:
    """Push-aware expected return per 1 unit staked at the recorded price."""
    if p_conditional is None or not number(p_conditional) or not valid_odds(american):
        return None
    if not (0.0 <= p_conditional <= 1.0 and 0.0 <= push_probability < 1.0):
        return None
    dec = decimal_odds(american)
    return (1.0 - push_probability) * (p_conditional * dec - 1.0)


def logit(probability: float) -> float:
    p = min(1.0 - 1e-9, max(1e-9, float(probability)))
    return math.log(p / (1.0 - p))


def sigmoid(value: float) -> float:
    if value >= 0:
        z = math.exp(-value)
        return 1.0 / (1.0 + z)
    z = math.exp(value)
    return z / (1.0 + z)


def blend_probability(p_a: float, p_b: float, weight_a: float) -> float:
    """Log-odds blend; weight_a is the market weight fitted on training data."""
    if not (0.0 <= weight_a <= 1.0):
        raise ValueError("Blend weight must be between 0 and 1")
    return sigmoid(weight_a * logit(p_a) + (1.0 - weight_a) * logit(p_b))


def _closing_side(event: dict, sport: str, target: tuple, kickoff, captured):
    matches = []
    for quote in event.get("closing") or []:
        if not isinstance(quote, dict):
            continue
        if quote.get("line_type") != "main":
            continue
        if market_identity(quote, sport) != target:
            continue
        if quote.get("is_stale") is not False:
            continue
        if not valid_odds(quote.get("price")):
            continue
        closed = stamp(quote.get("closing_at"))
        seen = stamp(quote.get("closing_last_seen_at")) or closed
        if not closed or not seen:
            continue
        if closed > seen or closed < captured:
            continue
        if not (captured <= seen <= kickoff):
            continue
        if kickoff - seen > CLOSING_MAX_AGE:
            continue
        matches.append((seen, int(quote["price"])))
    if not matches:
        return None, "missing_price"
    latest = max(seen for seen, _ in matches)
    prices = {price for seen, price in matches if seen == latest}
    if len(prices) != 1:
        return None, "ambiguous_price"
    return {"price": next(iter(prices)), "seen": latest}, None


def closing_pair(event: dict, sport: str, identity: tuple, kickoff, captured):
    """Require exact same player, market, side and line with both main prices."""
    market, player, side, line = identity
    if side not in ("over", "under"):
        return None, "unsupported_side"
    if not kickoff or not captured or captured >= kickoff:
        return None, "invalid_time"
    target = (market, player, side, line)
    opposite = (market, player, "under" if side == "over" else "over", line)
    own, reason = _closing_side(event, sport, target, kickoff, captured)
    if not own:
        return None, reason
    other, reason = _closing_side(event, sport, opposite, kickoff, captured)
    if not other:
        return None, "ambiguous_price" if reason == "ambiguous_price" else "missing_opposite_price"
    try:
        fair = no_vig_pair(own["price"], other["price"])
    except ValueError:
        return None, "invalid_price_pair"
    return {
        "price": own["price"],
        "opposite_price": other["price"],
        "closing_seen": own["seen"].isoformat(),
        "opposite_seen": other["seen"].isoformat(),
        "no_vig_side": fair["no_vig_side"],
        "no_vig_opposite": fair["no_vig_opposite"],
        "overround": fair["overround"],
    }, None


def event_grade(event: dict, sport: str, identity: tuple, kickoff):
    rows = []
    for grade in event.get("grades") or []:
        if not isinstance(grade, dict):
            continue
        if market_identity(grade, sport) != identity:
            continue
        if grade.get("grade") not in ("won", "lost", "push"):
            continue
        resolved = stamp(grade.get("resolved_at"))
        if not resolved or resolved < kickoff:
            continue
        rows.append(grade)
    grades = {grade["grade"] for grade in rows}
    if len(grades) != 1:
        return None
    return {"won": "win", "lost": "loss", "push": "push"}[next(iter(grades))]


def qualifies_forecast(row: dict, thresholds=None) -> bool:
    thresholds = thresholds or THRESHOLD
    sport = row.get("sport")
    if sport not in thresholds:
        return False
    if row.get("eligible") is not True or row.get("reviewRequired") is not False:
        return False
    score = row.get("score")
    return number(score) and thresholds[sport] <= score <= 100


def _forecast_candidates(raw_rows: Iterable[dict], counts: collections.Counter):
    """Deduplicate across model versions by the earliest frozen forecast."""
    chosen = {}
    for row in first_forecasts(list(raw_rows)):
        counts["frozen_forecasts"] += 1
        if not qualifies_forecast(row):
            counts["not_qualified"] += 1
            continue
        identity = candidate_identity(row)
        if not identity:
            counts["unsupported_selection"] += 1
            continue
        if row.get("sport") not in SPORT:
            counts["unsupported_sport"] += 1
            continue
        captured = stamp(row.get("capturedAt"))
        if not captured:
            counts["invalid_time"] += 1
            continue
        key = (row["sport"], str(row.get("gameId")), str(row.get("playerId")), identity)
        rank = (captured, str(row.get("modelVersion") or ""), str(row.get("id") or ""))
        if key not in chosen or rank < chosen[key][0]:
            chosen[key] = (rank, row, identity)
    return [(row, identity) for _, row, identity in chosen.values()]


def build_paired_rows(raw_rows: Iterable[dict], events: Iterable[dict], nba_games: dict | None = None):
    """Join qualified frozen forecasts to exact closing prices and grades."""
    counts = collections.Counter()
    nba_games = nba_games or {}
    events = list(events or [])
    rows = []
    for row, identity in _forecast_candidates(raw_rows, counts):
        counts["unique_qualified_selections"] += 1
        league = row["sport"]
        sport = SPORT[league]
        matches = matching_events(row, events, nba_games)
        if len(matches) != 1:
            counts["no_unique_event"] += 1
            continue
        event = matches[0]
        kickoff = stamp(event.get("commence_time"))
        captured = stamp(row.get("capturedAt"))
        if not kickoff or not captured or captured >= kickoff:
            counts["invalid_time"] += 1
            continue
        pair, reason = closing_pair(event, sport, identity, kickoff, captured)
        if not pair:
            counts[reason] += 1
            continue
        grade = event_grade(event, sport, identity, kickoff)
        if not grade:
            counts["unverified_grade"] += 1
            continue
        frozen_outcome = (row.get("outcome") or {}).get("status")
        if frozen_outcome not in ("win", "loss", "push") or frozen_outcome != grade:
            counts["grade_disagreement_or_void"] += 1
            continue
        push = row.get("pushProbability")
        win_probability = row.get("probability")
        if not number(push) or not number(win_probability):
            counts["invalid_probability"] += 1
            continue
        if not (0.0 <= push < 1.0 and 0.0 <= win_probability <= 1.0 - push + 1e-9):
            counts["invalid_probability"] += 1
            continue
        p_b = min(1.0, max(0.0, win_probability / (1.0 - push)))
        market, player, side, line = identity
        rows.append({
            "sport": league,
            "gameId": str(row.get("gameId")),
            "gameKey": league + ":" + str(row.get("gameId")),
            "playerId": str(row.get("playerId")),
            "player": player,
            "market": market,
            "side": side,
            "direction": side,
            "line": line,
            "modelVersion": row.get("modelVersion"),
            "matchupScore": row.get("score"),
            "capturedAt": captured.isoformat(),
            "kickoff": kickoff.isoformat(),
            "outcome": grade,
            "pushProbability": float(push),
            "modelWinProbability": float(win_probability),
            "p_a": min(1.0, max(0.0, pair["no_vig_side"])),
            "p_b": p_b,
            "recordedPrice": pair["price"],
            "oppositePrice": pair["opposite_price"],
            "overround": pair["overround"],
            "closingSeen": pair["closing_seen"],
            "priceSource": "closing",
            "providerEventId": str(event.get("provider_event_id")),
        })
        counts["matched"] += 1
    return rows, dict(counts)


def _dates(rows: Iterable[dict]) -> dict:
    stamps = sorted(row["kickoff"] for row in rows if row.get("kickoff"))
    return {"first_kickoff": stamps[0] if stamps else None, "last_kickoff": stamps[-1] if stamps else None}


def coverage_summary(rows: Iterable[dict]) -> dict:
    rows = list(rows or [])
    return {
        "rows": len(rows),
        "games": len({row.get("gameKey") for row in rows}),
        "by_sport": dict(sorted(collections.Counter(row.get("sport") for row in rows).items())),
        "by_market": dict(sorted(collections.Counter(row.get("market") for row in rows).items())),
        "by_direction": dict(sorted(collections.Counter(row.get("direction") for row in rows).items())),
        "resolved": dict(sorted(collections.Counter(row.get("outcome") for row in rows).items())),
        "model_versions": dict(sorted(collections.Counter(str(row.get("modelVersion")) for row in rows).items())),
        **_dates(rows),
    }


def split_train_holdout(rows: Iterable[dict], lock: dict):
    """Chronological split with a predeclared locked holdout block."""
    holdout_start = stamp(lock["holdout_start"])
    holdout_end = stamp(lock["holdout_end"])
    if not holdout_start or not holdout_end or holdout_end <= holdout_start:
        raise ValueError("Invalid holdout lock")
    training, holdout, excluded = [], [], []
    for row in rows or []:
        kickoff = stamp(row.get("kickoff"))
        if not kickoff:
            excluded.append(row)
        elif kickoff < holdout_start:
            training.append(row)
        elif holdout_start <= kickoff < holdout_end:
            holdout.append(row)
        else:
            excluded.append(row)
    train_games = {row["gameKey"] for row in training}
    holdout_games = {row["gameKey"] for row in holdout}
    if train_games & holdout_games:
        raise ValueError("A game appears in both training and holdout")
    return {
        "training_rows": training,
        "holdout_rows": holdout,
        "excluded_rows": excluded,
        "training": coverage_summary(training),
        "holdout": coverage_summary(holdout),
        "excluded": len(excluded),
        "lock": {
            "holdout_start": lock["holdout_start"],
            "holdout_end": lock["holdout_end"],
            "training_before": lock["holdout_start"],
            "retired": bool(lock.get("retired")),
            "status": lock.get("status"),
        },
    }


def fit_blend_weight(rows: Iterable[dict], sport: str | None = None) -> dict:
    """Fit market weight on training rows only using game-balanced Brier."""
    rows = [row for row in rows or [] if row.get("outcome") in ("win", "loss")]
    if sport is not None:
        rows = [row for row in rows if row.get("sport") == sport]
    if not rows:
        return {"weight": None, "rows": 0, "games": 0, "grid": list(BLEND_GRID)}
    counts = collections.Counter(row["gameKey"] for row in rows)
    games = len(counts)
    best_weight, best_loss = None, None
    for weight in BLEND_GRID:
        total = 0.0
        for row in rows:
            p = blend_probability(row["p_a"], row["p_b"], weight)
            y = 1.0 if row["outcome"] == "win" else 0.0
            total += (p - y) ** 2 / counts[row["gameKey"]]
        loss = total / games
        if best_loss is None or loss < best_loss - 1e-15:
            best_weight, best_loss = weight, loss
    return {
        "weight": best_weight,
        "rows": len(rows),
        "games": games,
        "train_game_balanced_brier": round(best_loss, 6) if best_loss is not None else None,
        "grid": list(BLEND_GRID),
    }


def fit_blend_weights(training_rows: Iterable[dict]) -> dict:
    rows = list(training_rows or [])
    sports = sorted({row.get("sport") for row in rows if row.get("sport") in SPORT})
    return {sport: fit_blend_weight(rows, sport) for sport in sports}


def _weight_for(weights: dict | None, sport: str):
    entry = (weights or {}).get(sport)
    if isinstance(entry, dict):
        return entry.get("weight")
    if number(entry):
        return float(entry)
    return None


def add_predictions(rows: Iterable[dict], weights: dict | None = None):
    output = []
    for source in rows or []:
        row = dict(source)
        predictions = {}
        for model in MODEL_NAMES:
            p = None
            push_for_ev = 0.0
            if model == "A":
                p = row.get("p_a")
                # A has no push estimate; use zero push for EV ranking. Pushes
                # still settle as 0 in actual ROI.
                push_for_ev = 0.0
            elif model == "B":
                p = row.get("p_b")
                push_for_ev = row.get("pushProbability", 0.0)
            elif model == "C":
                weight = _weight_for(weights, row.get("sport"))
                if weight is not None and row.get("p_a") is not None and row.get("p_b") is not None:
                    p = blend_probability(row["p_a"], row["p_b"], weight)
                push_for_ev = row.get("pushProbability", 0.0)
            ev = expected_return(p, push_for_ev, row.get("recordedPrice"))
            profit = None
            if row.get("outcome") in ("win", "loss", "push") and valid_odds(row.get("recordedPrice")):
                if row["outcome"] == "push":
                    profit = 0.0
                elif row["outcome"] == "win":
                    profit = decimal_odds(row["recordedPrice"]) - 1.0
                else:
                    profit = -1.0
            predictions[model] = {"p": p, "ev": ev, "profit": profit, "weight": _weight_for(weights, row.get("sport")) if model == "C" else None}
        row["pred"] = predictions
        output.append(row)
    return output


def calibration_metrics(rows: Iterable[dict], model: str) -> dict:
    rows = list(rows or [])
    resolved = [
        row for row in rows
        if row.get("outcome") in ("win", "loss")
        and row.get("pred", {}).get(model, {}).get("p") is not None
    ]
    if not resolved:
        return {"rows": 0, "games": 0, "brier": None, "log_loss": None, "bins": []}
    brier = sum((row["pred"][model]["p"] - (1.0 if row["outcome"] == "win" else 0.0)) ** 2 for row in resolved) / len(resolved)
    log_loss = 0.0
    for row in resolved:
        p = min(1.0 - 1e-12, max(1e-12, row["pred"][model]["p"]))
        log_loss += -math.log(p if row["outcome"] == "win" else 1.0 - p)
    log_loss /= len(resolved)
    bins = []
    for index in range(10):
        group = [
            row for row in resolved
            if min(9, int(row["pred"][model]["p"] * 10)) == index
        ]
        if group:
            bins.append({
                "bin": index,
                "rows": len(group),
                "predicted": round(sum(row["pred"][model]["p"] for row in group) / len(group), 6),
                "observed": round(sum(1.0 for row in group if row["outcome"] == "win") / len(group), 6),
            })
    return {
        "rows": len(resolved),
        "games": len({row["gameKey"] for row in resolved}),
        "brier": round(brier, 6),
        "log_loss": round(log_loss, 6),
        "bins": bins,
    }


def _clv_metrics(rows: list[dict]) -> dict:
    matched = [row for row in rows if number(row.get("clv_pp"))]
    if not matched:
        return {"matched": 0, "mean_clv_probability_points": None, "beat_close": 0, "equal_close": 0, "worse_close": 0}
    return {
        "matched": len(matched),
        "mean_clv_probability_points": round(sum(row["clv_pp"] for row in matched) / len(matched), 4),
        "beat_close": sum(row["clv_pp"] > 1e-12 for row in matched),
        "equal_close": sum(abs(row["clv_pp"]) <= 1e-12 for row in matched),
        "worse_close": sum(row["clv_pp"] < -1e-12 for row in matched),
    }


def selection_metrics(rows: Iterable[dict], model: str) -> dict:
    rows = [
        row for row in (rows or [])
        if row.get("pred", {}).get(model, {}).get("ev") is not None
        and row.get("outcome") in ("win", "loss", "push")
    ]
    if not rows:
        return {
            "selections": 0, "games": 0, "wins": 0, "losses": 0, "pushes": 0,
            "profit_units": 0.0, "roi_at_recorded_price": None, "mean_ev": None,
            "brier": None, "log_loss": None, "clv": _clv_metrics([]),
        }
    profits = [row["pred"][model]["profit"] for row in rows if row["pred"][model]["profit"] is not None]
    brier = None
    log_loss = None
    resolved = [row for row in rows if row["outcome"] in ("win", "loss")]
    if resolved:
        brier = sum((row["pred"][model]["p"] - (1.0 if row["outcome"] == "win" else 0.0)) ** 2 for row in resolved) / len(resolved)
        log_loss = 0.0
        for row in resolved:
            p = min(1.0 - 1e-12, max(1e-12, row["pred"][model]["p"]))
            log_loss += -math.log(p if row["outcome"] == "win" else 1.0 - p)
        log_loss /= len(resolved)
    return {
        "selections": len(rows),
        "games": len({row["gameKey"] for row in rows}),
        "wins": sum(row["outcome"] == "win" for row in rows),
        "losses": sum(row["outcome"] == "loss" for row in rows),
        "pushes": sum(row["outcome"] == "push" for row in rows),
        "profit_units": round(sum(profits), 4) if profits else 0.0,
        "roi_at_recorded_price": round(sum(profits) / len(profits), 6) if profits else None,
        "mean_ev": round(sum(row["pred"][model]["ev"] for row in rows) / len(rows), 6),
        "brier": round(brier, 6) if brier is not None else None,
        "log_loss": round(log_loss, 6) if log_loss is not None else None,
        "clv": _clv_metrics(rows),
    }


def _split_groups(rows: list[dict], field: str) -> dict:
    groups = collections.defaultdict(list)
    for row in rows:
        groups[str(row.get(field))].append(row)
    return dict(sorted(groups.items()))


def rule_metrics(rows: Iterable[dict], model: str) -> dict:
    rows = list(rows or [])
    def block(subset):
        return {
            "overall": selection_metrics(subset, model),
            "by_sport": {key: selection_metrics(value, model) for key, value in _split_groups(subset, "sport").items()},
            "by_market": {key: selection_metrics(value, model) for key, value in _split_groups(subset, "market").items()},
            "by_direction": {key: selection_metrics(value, model) for key, value in _split_groups(subset, "direction").items()},
        }
    return block(rows)


def _select_primary(predicted_rows: list[dict], model: str) -> list[dict]:
    groups = collections.defaultdict(list)
    for row in predicted_rows:
        if row.get("pred", {}).get(model, {}).get("ev") is None:
            continue
        if row.get("outcome") not in ("win", "loss", "push"):
            continue
        groups[row["gameKey"]].append(row)
    chosen = []
    for game in sorted(groups):
        ordered = sorted(
            groups[game],
            key=lambda row: (
                -row["pred"][model]["ev"],
                str(row.get("playerId")),
                str(row.get("market")),
                str(row.get("side")),
                float(row.get("line") or 0.0),
            ),
        )
        chosen.append(ordered[0])
    return chosen


def _select_positive_ev(predicted_rows: list[dict], model: str) -> list[dict]:
    return [
        row for row in predicted_rows
        if row.get("pred", {}).get(model, {}).get("ev") is not None
        and row["pred"][model]["ev"] > 0
        and row.get("outcome") in ("win", "loss", "push")
    ]


def model_report(rows: Iterable[dict], weights: dict | None = None) -> dict:
    predicted = add_predictions(rows, weights)
    report = {}
    for model in MODEL_NAMES:
        if not any(row["pred"][model]["p"] is not None for row in predicted):
            report[model] = {"available": False, "reason": "no probability rows"}
            continue
        primary = _select_primary(predicted, model)
        secondary = _select_positive_ev(predicted, model)
        calibration_by_sport = {
            sport: calibration_metrics(subset, model)
            for sport, subset in _split_groups(predicted, "sport").items()
        }
        calibration_by_market = {
            market: calibration_metrics(subset, model)
            for market, subset in _split_groups(predicted, "market").items()
        }
        calibration_by_direction = {
            direction: calibration_metrics(subset, model)
            for direction, subset in _split_groups(predicted, "direction").items()
        }
        report[model] = {
            "available": True,
            "calibration_all": calibration_metrics(predicted, model),
            "calibration_by_sport": calibration_by_sport,
            "calibration_by_market": calibration_by_market,
            "calibration_by_direction": calibration_by_direction,
            "rules": {
                "primary_top_per_game": rule_metrics(primary, model),
                "secondary_positive_ev": rule_metrics(secondary, model),
            },
        }
    return report


def evaluate_closing(rows: Iterable[dict], lock: dict, thresholds: dict | None = None) -> dict:
    thresholds = thresholds or {
        "training_games": MIN_TRAIN_GAMES,
        "training_rows": MIN_TRAIN_ROWS,
        "holdout_games": MIN_HOLDOUT_GAMES,
        "holdout_rows": MIN_HOLDOUT_ROWS,
    }
    split = split_train_holdout(rows, lock)
    training_rows = split["training_rows"]
    holdout_rows = split["holdout_rows"]
    weights = fit_blend_weights(training_rows)
    training_report = model_report(training_rows, weights) if training_rows else {}
    holdout_report = model_report(holdout_rows, weights) if holdout_rows else {}
    training_cov = split["training"]
    holdout_cov = split["holdout"]
    retired = bool(lock.get("retired"))
    meets_thresholds = (
        training_cov["games"] >= thresholds["training_games"]
        and training_cov["rows"] >= thresholds["training_rows"]
        and holdout_cov["games"] >= thresholds["holdout_games"]
        and holdout_cov["rows"] >= thresholds["holdout_rows"]
    )
    return {
        "thresholds": thresholds,
        "coverage": {
            "training": training_cov,
            "holdout": holdout_cov,
            "excluded_outside_lock": split["excluded"],
        },
        "holdout_lock": split["lock"],
        "holdout_retired": retired,
        "holdout_status": (
            "RETIRED_READ_TWICE_DESCRIPTIVE_ONLY" if retired
            else ("LOCKED_OUT_OF_SAMPLE" if meets_thresholds else "LOCKED_BELOW_MINIMUMS")
        ),
        "meets_sample_size_thresholds": meets_thresholds,
        "sufficient_for_out_of_sample_test": meets_thresholds and not retired,
        "blend_fit": weights,
        "training_descriptive": training_report,
        "holdout_descriptive_only": holdout_report,
    }


def entry_no_vig(entry: dict) -> float | None:
    """Entry-time no-vig probability only when both prices were observed together."""
    own_odds = entry.get("american_odds")
    opposite_odds = entry.get("opposite_american_odds")
    if not valid_odds(own_odds) or not valid_odds(opposite_odds):
        return None
    observed = stamp(entry.get("observed_at"))
    opposite_observed = stamp(entry.get("opposite_observed_at"))
    forecast = stamp(entry.get("forecast_at"))
    board = stamp(entry.get("board_fetched_at"))
    start = stamp(entry.get("tipoff"))
    if not all((observed, opposite_observed, forecast, board, start)):
        return None
    if not (forecast <= min(observed, opposite_observed) <= max(observed, opposite_observed) <= board < start):
        return None
    if abs(observed - opposite_observed) > ENTRY_PAIR_MAX_GAP:
        return None
    return no_vig_pair(own_odds, opposite_odds)["no_vig_side"]


def clv_match(entry: dict, event: dict | None) -> dict | None:
    """Match an exact pregame entry to a later fresh hard-rock closing quote."""
    if not event:
        return None
    sport_league = entry.get("sport")
    if sport_league not in SPORT:
        return None
    sport = SPORT[sport_league]
    if event.get("sport") != sport:
        return None
    if str(event.get("provider_event_id")) != str(entry.get("provider_event_id")):
        return None
    start_tip = stamp(entry.get("tipoff"))
    start_event = stamp(event.get("commence_time"))
    observed = stamp(entry.get("observed_at"))
    if not all((start_tip, start_event, observed)):
        return None
    if abs((start_event - start_tip).total_seconds()) > 1800:
        return None
    cutoff = min(start_tip, start_event)
    if observed >= cutoff or not valid_odds(entry.get("american_odds")):
        return None
    target = (
        entry.get("market"),
        player_name(entry.get("player_name")),
        str(entry.get("side") or "").lower(),
        entry.get("line"),
    )
    if not target[1]:
        return None
    matches = []
    for quote in event.get("closing") or []:
        if not isinstance(quote, dict):
            continue
        if quote.get("provider_market") is not None and quote.get("provider_market") != entry.get("provider_market"):
            continue
        if quote.get("market") != entry.get("provider_market"):
            continue
        if quote.get("line_type") != entry.get("quote_line_type"):
            continue
        if quote.get("line_type") != "main":
            continue
        if quote.get("is_stale") is True or not valid_odds(quote.get("price")):
            continue
        if market_identity(quote, sport) != target:
            continue
        closed = stamp(quote.get("closing_at"))
        seen = stamp(quote.get("closing_last_seen_at")) or closed
        if not closed or not seen:
            continue
        if not (closed <= seen <= cutoff):
            continue
        if not (observed < seen and cutoff - seen <= CLOSING_MAX_AGE):
            continue
        matches.append((seen, int(quote["price"])))
    if not matches:
        return None
    latest = max(seen for seen, _ in matches)
    prices = {price for seen, price in matches if seen == latest}
    if len(prices) != 1:
        return None
    closing = next(iter(prices))
    entry_price = int(entry["american_odds"])
    entry_implied = implied(entry_price)
    closing_implied = implied(closing)
    return {
        "entry_price": entry_price,
        "closing_price": closing,
        "entry_implied": round(entry_implied, 6),
        "closing_implied": round(closing_implied, 6),
        "clv_probability_points": round(100.0 * (closing_implied - entry_implied), 4),
        "clv_decimal": round(decimal_odds(entry_price) / decimal_odds(closing) - 1.0, 6),
    }


def _forward_supported_market(sport: str, market: str) -> bool:
    if sport not in SPORT:
        return False
    allowed = set(MARKETS[SPORT[sport]].values()) - {"anytime_td", "first_td"}
    return market in allowed


def build_forward_rows(entries: Iterable[dict], grades: Iterable[dict], events: Iterable[dict] | None = None):
    """Build rows from real entry-time two-sided forward quotes and grades."""
    counts = collections.Counter()
    grade_map = {
        grade.get("entry_key"): grade.get("grade")
        for grade in (grades or [])
        if grade.get("grade") in ("won", "lost", "push")
    }
    event_map = {}
    for event in events or []:
        key = (str(event.get("sport")), str(event.get("provider_event_id")))
        event_map[key] = event
    rows = []
    for entry in entries or []:
        counts["entries"] += 1
        sport = entry.get("sport")
        if sport not in SPORT:
            counts["unsupported_sport"] += 1
            continue
        if entry.get("quote_line_type") != "main":
            counts["not_main_line"] += 1
            continue
        market = entry.get("market")
        side = str(entry.get("side") or "").lower()
        line = entry.get("line")
        if not _forward_supported_market(sport, market) or side not in ("over", "under") or not number(line) or line <= 0:
            counts["unsupported_selection"] += 1
            continue
        grade = grade_map.get(entry.get("entry_key"))
        if grade not in ("won", "lost", "push"):
            counts["unresolved_or_void"] += 1
            continue
        outcome = {"won": "win", "lost": "loss", "push": "push"}[grade]
        observed = stamp(entry.get("observed_at"))
        forecast = stamp(entry.get("forecast_at"))
        start = stamp(entry.get("tipoff"))
        if not all((observed, forecast, start)) or forecast > observed or observed >= start:
            counts["invalid_time"] += 1
            continue
        if not valid_odds(entry.get("american_odds")):
            counts["invalid_price"] += 1
            continue
        win_probability = entry.get("win_probability")
        push = entry.get("push_probability")
        if not number(win_probability) or not number(push) or not (0.0 <= push < 1.0):
            counts["invalid_probability"] += 1
            continue
        if not (0.0 <= win_probability <= 1.0 - push + 1e-9):
            counts["invalid_probability"] += 1
            continue
        p_b = min(1.0, max(0.0, win_probability / (1.0 - push)))
        p_a = entry_no_vig(entry)
        if p_a is None:
            counts["missing_or_ambiguous_opposite_entry_price"] += 1
        event = event_map.get((SPORT[sport], str(entry.get("provider_event_id"))))
        clv = clv_match(entry, event)
        if clv is None:
            counts["no_fresh_same_line_closing_quote"] += 1
        rows.append({
            "sport": sport,
            "gameId": str(entry.get("game_id")),
            "gameKey": sport + ":" + str(entry.get("game_id")),
            "playerId": str(entry.get("player_id")),
            "player": str(entry.get("player_name") or ""),
            "market": market,
            "side": side,
            "direction": side,
            "line": float(line),
            "modelVersion": entry.get("model_version"),
            "matchupScore": entry.get("matchup_score"),
            "capturedAt": forecast.isoformat(),
            "kickoff": start.isoformat(),
            "outcome": outcome,
            "pushProbability": float(push),
            "modelWinProbability": float(win_probability),
            "p_a": p_a,
            "p_b": p_b,
            "recordedPrice": int(entry["american_odds"]),
            "priceSource": "entry",
            "providerEventId": str(entry.get("provider_event_id")),
            "clv_pp": clv["clv_probability_points"] if clv else None,
            "clv_decimal": clv["clv_decimal"] if clv else None,
            "entry_key": entry.get("entry_key"),
        })
        counts["matched"] += 1
    return rows, dict(counts)


def forward_coverage(rows: Iterable[dict]) -> dict:
    rows = list(rows or [])
    return {
        "rows": len(rows),
        "games": len({row.get("gameKey") for row in rows}),
        "by_sport": dict(sorted(collections.Counter(row.get("sport") for row in rows).items())),
        "by_market": dict(sorted(collections.Counter(row.get("market") for row in rows).items())),
        "by_direction": dict(sorted(collections.Counter(row.get("direction") for row in rows).items())),
        "with_entry_no_vig": sum(row.get("p_a") is not None for row in rows),
        "with_clv": sum(number(row.get("clv_pp")) for row in rows),
        "resolved": dict(sorted(collections.Counter(row.get("outcome") for row in rows).items())),
    }


def evaluate_forward(entry_rows: Iterable[dict], weights: dict | None = None) -> dict:
    rows = list(entry_rows or [])
    coverage = forward_coverage(rows)
    sufficient = coverage["games"] >= MIN_FORWARD_GAMES and coverage["rows"] >= MIN_FORWARD_ROWS
    return {
        "label": "ENTRY_PRICE_EVIDENCE",
        "thresholds": {"games": MIN_FORWARD_GAMES, "rows": MIN_FORWARD_ROWS},
        "coverage": coverage,
        "sufficient_for_entry_price_evidence": sufficient,
        "model_results": model_report(rows, weights) if sufficient else {},
        "note": (
            "Entry ROI uses only actually observed two-sided pregame quotes. "
            "A needs both contemporaneous sides; C uses the blend weight fitted on older closing-price training rows."
        ),
    }
