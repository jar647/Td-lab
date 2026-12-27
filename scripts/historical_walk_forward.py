"""Historical walk-forward research on frozen pregame player-prop forecasts.

This module is deliberately separate from the live forward test. It never
writes to Supabase, never changes a threshold, never promotes a model, and
never treats historical research as prospective evidence. Local outcome files
store a batched `checkedAt` timestamp, so a conservative deterministic
settlement time (`startsAt + 12 hours`) is used for chronological ordering.
That buffer is later than NBA/NFL games finish and cannot leak future results
into earlier training rows.
"""
from __future__ import annotations

import collections
import datetime as dt
import json
import math
from pathlib import Path

from scripts.propline_price_benchmark import (
    THRESHOLD, candidate_identity, first_forecasts, number,
)
from scripts.propline_provider import stamp

ROOT = Path(__file__).resolve().parents[1]
FILES = ("full_scale_candidate_learning.json", "nba_candidate_learning.json", "nfl_candidate_learning.json")
MIN_TRAIN_GAMES = 30
MIN_TEST_GAMES = 10
MIN_TRAIN_ROWS = 200
MIN_TEST_ROWS = 100
MIN_BIN_TRAIN_GAMES = 10
SETTLEMENT_BUFFER = dt.timedelta(hours=12)
OUTCOME_GRADE = {"win": "won", "loss": "lost", "push": "push"}


def _resolve_time(row):
    start = stamp(row.get("startsAt"))
    return start + SETTLEMENT_BUFFER if start else None


def historical_rows(rows):
    """Return qualified frozen pregame rows as un-priced holdout records."""
    out = []
    for row in first_forecasts(rows):
        sport = row.get("sport")
        if sport not in THRESHOLD or row.get("eligible") is not True or row.get("reviewRequired") is not False:
            continue
        if not number(row.get("score")) or not THRESHOLD[sport] <= row["score"] <= 100:
            continue
        if not candidate_identity(row) or not row.get("gameId"):
            continue
        captured, kickoff = stamp(row.get("capturedAt")), stamp(row.get("startsAt"))
        outcome = row.get("outcome") or {}
        grade = OUTCOME_GRADE.get(outcome.get("status"))
        push = row.get("pushProbability")
        if not captured or not kickoff or captured >= kickoff or not grade:
            continue
        if not number(row.get("probability")) or not number(push) or push >= 1:
            continue
        p = row["probability"] / (1 - push)
        if not math.isfinite(p) or not 0 <= p <= 1:
            continue
        out.append({
            "game": str(row["gameId"]), "sport": sport, "model": row.get("modelVersion") or "unknown",
            "kickoff": kickoff.isoformat(), "captured": captured.isoformat(),
            "resolved": _resolve_time(row).isoformat(), "grade": grade, "p": p,
        })
    return out


def chronological_holdout(rows, min_train_games=MIN_TRAIN_GAMES, min_test_games=MIN_TEST_GAMES,
                          min_train_rows=MIN_TRAIN_ROWS, min_test_rows=MIN_TEST_ROWS):
    """Mirror the production calibration coverage rule without using prices."""
    by_game = {r["game"]: r["kickoff"] for r in rows}
    ordered = sorted(by_game, key=lambda g: (by_game[g], g))
    test_count = max(min_test_games, math.ceil(len(ordered) * .2))
    cut = max(0, len(ordered) - test_count)
    test_ids = set(ordered[cut:])
    raw_test = [r for r in rows if r["game"] in test_ids]
    first_test_capture = min((stamp(r["captured"]) for r in raw_test), default=None)
    train = [r for r in rows if r["game"] not in test_ids and first_test_capture
             and stamp(r["resolved"]) < first_test_capture
             and r["grade"] != "push" and r["p"] is not None]
    test = [r for r in raw_test if r["grade"] != "push" and r["p"] is not None]
    coverage = {
        "train_games": len({r["game"] for r in train}),
        "test_games": len({r["game"] for r in test}),
        "train_resolved": len(train),
        "test_resolved": len(test),
    }
    required = {
        "train_games": min_train_games, "test_games": min_test_games,
        "train_resolved": min_train_rows, "test_resolved": min_test_rows,
    }
    result = {
        "status": "INSUFFICIENT_GAME_COVERAGE", "promote": False,
        "counts_toward_live_forward": False, "research_only": True,
        **coverage, "required": required,
    }
    if any(coverage[k] < v for k, v in required.items()):
        return result

    def pbin(p):
        return min(9, int(p * 10))

    def mean(xs):
        return sum(xs) / len(xs)

    buckets = collections.defaultdict(lambda: collections.defaultdict(list))
    for r in train:
        buckets[pbin(r["p"])][r["game"]].append(float(r["grade"] == "won"))
    corrected = []
    for r in test:
        games = buckets[pbin(r["p"])]
        if len(games) < MIN_BIN_TRAIN_GAMES:
            continue
        observed = mean([mean(v) for v in games.values()])
        weight = len(games) / (len(games) + 20)
        corrected.append({**r, "calibrated_p": (1 - weight) * r["p"] + weight * observed})
    if len(corrected) < min_test_rows or len({r["game"] for r in corrected}) < min_test_games:
        return {**result, "status": "INSUFFICIENT_BIN_COVERAGE", "corrected_rows": len(corrected)}

    def game_balanced_brier(field):
        groups = collections.defaultdict(list)
        for r in corrected:
            groups[r["game"]].append((r[field] - (r["grade"] == "won")) ** 2)
        return round(mean([mean(v) for v in groups.values()]), 5)

    return {
        **result, "status": "HOLDOUT_DIAGNOSTIC_ONLY",
        "corrected_rows": len(corrected),
        "corrected_games": len({r["game"] for r in corrected}),
        "raw_brier_game_balanced": game_balanced_brier("p"),
        "calibrated_brier_game_balanced": game_balanced_brier("calibrated_p"),
        "brier_improved": game_balanced_brier("calibrated_p") < game_balanced_brier("p"),
    }


def clustering_diagnostics(rows):
    """Show why raw pick counts overstate independent evidence within games."""
    by_game = collections.defaultdict(list)
    for r in rows:
        if r["grade"] in ("won", "lost"):
            by_game[r["game"]].append(1 if r["grade"] == "won" else 0)
    groups = [ys for ys in by_game.values() if len(ys) >= 2]
    if len(groups) < 2:
        return {"games": len(by_game), "picks": sum(len(v) for v in by_game.values()),
                "picks_per_game": None, "icc": None, "effective_rows": None}
    n = sum(len(ys) for ys in groups)
    k = len(groups)
    grand = sum(sum(ys) for ys in groups) / n
    ssb = sum(len(ys) * (sum(ys) / len(ys) - grand) ** 2 for ys in groups)
    ssw = sum(sum((y - sum(ys) / len(ys)) ** 2 for y in ys) for ys in groups)
    msb = ssb / (k - 1)
    msw = ssw / (n - k)
    mbar = n / k
    denom = msb + (mbar - 1) * msw
    rho = max(0.0, (msb - msw) / denom) if denom else 0.0
    effective = n / (1 + (mbar - 1) * rho)
    return {
        "games": len(by_game), "picks": sum(len(v) for v in by_game.values()),
        "picks_per_game": round(n / k, 2), "icc": round(rho, 4),
        "effective_rows": round(effective, 1),
    }


def existing_research():
    """Summarize already checked-in historical research without re-labeling it."""
    def read(rel):
        path = ROOT / "data" / rel
        return json.loads(path.read_text()) if path.exists() else None

    daily = read("nba_daily_learning.json") or {}
    prob = read("probability_model.json") or {}
    hist = read("history_audit.json") or {}
    epa = read("game_picks_epa_comparison.json") or {}
    sim = read("game_simulator_learning.json") or {}
    daily_models = {}
    for name, markets in (daily.get("models") or {}).items():
        daily_models[name] = {
            market: {k: (v.get(k) if isinstance(v, dict) else v)
                     for k in ("n", "distinct_games", "distinct_days", "walk_forward_holdout_days",
                               "walk_forward_holdout_forecasts", "baseline_holdout_mae",
                               "bias_challenger_holdout_mae")}
            for market, v in markets.items()
        }
    return {
        "nba_daily_learning": {
            "status": daily.get("status"), "graded_projection_rows": daily.get("graded_projection_rows"),
            "distinct_graded_game_days": daily.get("distinct_graded_game_days"),
            "source": daily.get("source"), "models": daily_models,
        },
        "nfl_td_probability_model": {
            "status": prob.get("status"), "method": prob.get("method"), "source": prob.get("source"),
            "train_weeks": prob.get("train_weeks"), "test_weeks": prob.get("test_weeks"),
            "train_players": prob.get("train_players"), "test_players": prob.get("test_players"),
            "holdout_brier": prob.get("holdout_brier"), "holdout_baseline_brier": prob.get("holdout_baseline_brier"),
        },
        "nfl_weekly_history": {
            "snapshot_weeks": hist.get("snapshot_weeks"), "graded_weeks": hist.get("graded_weeks"),
            "eligible_graded_weeks": hist.get("eligible_graded_weeks"), "policy": hist.get("policy"),
        },
        "nfl_prior_week_walk_forward": {
            "status": epa.get("status"), "method": epa.get("method"),
            "records": len(epa.get("records") or []),
            "seasons": sorted({str(r.get("season")) for r in epa.get("records") or []}),
        },
        "game_simulator_learning": {
            "mode": sim.get("mode"),
            "groups": len(sim.get("groups") or []),
            "records": len(sim.get("records") or []),
            "frozen_graded_games": sum(int(g.get("frozen") or 0) for g in sim.get("groups") or []),
        },
        "note": "Existing artifacts are historical descriptions from their own sources. "
                "They are not merged into the live forward calibration holdout.",
    }


def build_report(rows=None):
    if rows is None:
        rows = []
        for name in FILES:
            rows.extend(json.loads((ROOT / "data/recommendations" / name).read_text()).get("rows", []))
    records = historical_rows(rows)
    groups = collections.defaultdict(list)
    for r in records:
        groups[(r["sport"], r["model"])].append(r)
    models = []
    for (sport, model), group in sorted(groups.items()):
        models.append({
            "sport": sport, "model": model,
            "qualified_final_rows": len(group), "games": len({r["game"] for r in group}),
            "first_kickoff": min(r["kickoff"] for r in group),
            "last_kickoff": max(r["kickoff"] for r in group),
            "clustering": clustering_diagnostics(group),
            "calibration_holdout": chronological_holdout(group),
        })
    return {
        "status": "HISTORICAL_RESEARCH_ONLY_NOT_LIVE_FORWARD",
        "counts_toward_live_forward": False,
        "promotion": "DISABLED_NO_THRESHOLD_CHANGE",
        "method": "Frozen pregame forecasts graded by stored official outcomes. Chronological split "
                  "uses startsAt + 12h as a conservative deterministic settlement time; training "
                  "rows must settle before the first test forecast is captured. No future results, "
                  "no re-created forecasts, no outcome-based selection.",
        "rule": {
            "train_games": MIN_TRAIN_GAMES, "test_games": MIN_TEST_GAMES,
            "train_picks": MIN_TRAIN_ROWS, "test_picks": MIN_TEST_ROWS,
            "test_games_rule": "max(10, ceil(20% of graded games))",
            "per_bin_min_train_games": MIN_BIN_TRAIN_GAMES,
        },
        "models": models,
        "existing_research": existing_research(),
        "limits": [
            "Historical research is separate from the live prospective forward test.",
            "Local frozen outcomes are batch-updated; startsAt + 12h is conservative, not proof of exact finish time.",
            "Pick counts overstate independent evidence because several picks share one game; see clustering.",
            "No pass threshold, pass rule or model version is changed by this report.",
            "No odds or ROI claim: local frozen files have no verified pregame entry price.",
        ],
    }


def main():
    print("HISTORICAL_WALK_FORWARD:", json.dumps(build_report(), allow_nan=False, separators=(",", ":")))


if __name__ == "__main__":
    main()
