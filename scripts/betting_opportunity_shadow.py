"""Read-only weekly forward shadow scoring for the A/B/C player-prop research.

The shadow window is locked to start at 2026-12-24T00:00:00Z in
``research/betting_opportunity_forward_shadow.json``.  It reuses the existing
private forward tables:

  prop_shop_odds_forward_entries  (entry-time quotes, model B probability)
  prop_shop_odds_forward_grades   (verified settlement receipts)
  prop_shop_odds_history_events   (closing quotes, for CLV only)

No Supabase writes happen here.  Entry-time probabilities and picks are
derived only from immutable entry fields (own price, contemporaneous opposite
price, forecast/board times and stored model B probability).  Closing prices
and grades are used only after the pick is fixed: grades for scoring, closing
quotes for CLV.  No raw prices are printed or written to artifacts.
"""
from __future__ import annotations

import argparse
import collections
import datetime as dt
import json
import os
import urllib.parse
from pathlib import Path

from scripts.betting_opportunity_backtest import (
    MODEL_NAMES,
    add_predictions,
    blend_probability,
    build_forward_rows,
    entry_no_vig,
    expected_return,
    forward_coverage,
    model_report,
    valid_odds,
)
from scripts.propline_forward_entries import TABLE, read_pages
from scripts.propline_forward_grades import GRADES
from scripts.propline_price_benchmark import SPORT, number
from scripts.propline_provider import stamp, valid_price
from scripts.propline_store import PrivateStore, StoreUnavailable, UTC

ROOT = Path(__file__).resolve().parents[1]
LOCK_PATH = ROOT / "research" / "betting_opportunity_forward_shadow.json"
HISTORY_TABLE = "prop_shop_odds_history_events"
VALID_GRADES = ("won", "lost", "push")


def load_shadow_lock(path=LOCK_PATH):
    return json.loads(Path(path).read_text())


def shadow_weights(lock):
    weights = lock.get("frozen_blend_weights") or {}
    for sport in lock.get("sports") or ("NBA", "NFL"):
        entry = weights.get(sport)
        if not isinstance(entry, dict) or not number(entry.get("weight")):
            raise ValueError("Missing frozen blend weight for " + str(sport))
        if not 0.0 <= float(entry["weight"]) <= 1.0:
            raise ValueError("Invalid frozen blend weight for " + str(sport))
    return weights


def select_shadow_window(entries, grades, lock):
    """Filter entries and grades to the locked forward shadow window."""
    start = stamp(lock.get("start"))
    if not start:
        raise ValueError("Invalid shadow start time")
    window_entries = []
    for entry in entries or []:
        tipoff = stamp(entry.get("tipoff"))
        if tipoff and tipoff >= start:
            window_entries.append(entry)
    keys = {str(entry.get("entry_key")) for entry in window_entries if entry.get("entry_key")}
    window_grades = []
    for grade in grades or []:
        if str(grade.get("entry_key")) not in keys:
            continue
        resolved = stamp(grade.get("resolved_at"))
        if grade.get("grade") in VALID_GRADES and resolved and resolved >= start:
            window_grades.append(grade)
    return window_entries, window_grades


def entry_model_snapshot(entry, weights):
    """Snapshot each model's entry-time probability and EV from entry fields only.

    This function intentionally does not accept closing quotes, grades or
    outcomes.  It freezes A (entry no-vig), B (stored frozen model probability)
    and C (frozen log-odds blend) before any result is known.
    """
    sport = entry.get("sport")
    if sport not in weights:
        raise ValueError("No frozen weight for sport")
    p_a = entry_no_vig(entry)
    win_probability = entry.get("win_probability")
    push = entry.get("push_probability")
    p_b = None
    if number(win_probability) and number(push) and 0.0 <= push < 1.0:
        if 0.0 <= win_probability <= 1.0 - push + 1e-9:
            p_b = min(1.0, max(0.0, float(win_probability) / (1.0 - float(push))))
    p_c = None
    weight = weights[sport].get("weight")
    if p_a is not None and p_b is not None and number(weight):
        p_c = blend_probability(p_a, p_b, float(weight))
    price = entry.get("american_odds")
    probabilities = {"A": p_a, "B": p_b, "C": p_c}
    snapshot = {}
    for model in MODEL_NAMES:
        p = probabilities[model]
        push_for_ev = 0.0 if model == "A" else float(push or 0.0)
        ev = expected_return(p, push_for_ev, price) if p is not None else None
        snapshot[model] = {
            "probability": p,
            "ev": ev,
            "positive_ev": bool(ev is not None and ev > 0.0),
            "weight": float(weight) if model == "C" else None,
        }
    return {
        "entry_price": price if valid_odds(price) else None,
        "entry_no_vig": p_a,
        "models": snapshot,
    }


def read_forward_window(store, start):
    """Read only forward rows at or after the locked start. No row-cap changes."""
    entries = list(read_pages(
        store,
        TABLE,
        {"select": "*", "tipoff": "gte." + start, "order": "entry_key.asc"},
        limit=200,
    ))
    grades = list(read_pages(
        store,
        GRADES,
        {"select": "entry_key,grade,resolved_at", "resolved_at": "gte." + start, "order": "entry_key.asc"},
        limit=500,
    ))
    return entries, grades


def read_shadow_events(store, entries):
    """Read archived closing quotes for exact events, for CLV only."""
    groups = collections.defaultdict(list)
    for entry in entries or []:
        sport = SPORT.get(entry.get("sport"))
        if sport and entry.get("provider_event_id") is not None:
            groups[(sport, str(entry["provider_event_id"]))].append(entry)
    events = []
    counts = collections.Counter()
    for (sport, event_id), group in sorted(groups.items()):
        query = urllib.parse.urlencode({
            "select": "sport,provider_event_id,commence_time,closing",
            "sport": "eq." + sport,
            "provider_event_id": "eq." + event_id,
        })
        try:
            rows = store._request(HISTORY_TABLE + "?" + query)
        except StoreUnavailable:
            counts["history_unavailable"] += len(group)
            continue
        if not isinstance(rows, list) or len(rows) > 1:
            counts["history_invalid"] += len(group)
            continue
        if not rows:
            counts["history_missing"] += len(group)
            continue
        row = rows[0]
        if not isinstance(row.get("closing"), list):
            counts["history_closing_invalid"] += len(group)
            continue
        events.append({
            "sport": sport,
            "provider_event_id": event_id,
            "commence_time": row.get("commence_time"),
            "closing": row["closing"],
        })
        counts["history_events"] += 1
    return events, dict(counts)


def _annotate_entry_roi(value):
    if isinstance(value, dict):
        if "roi_at_recorded_price" in value:
            value["roi_at_entry_price"] = value["roi_at_recorded_price"]
        for item in value.values():
            _annotate_entry_roi(item)
    elif isinstance(value, list):
        for item in value:
            _annotate_entry_roi(item)
    return value


def _shadow_coverage(rows, scoring_rows, window_entries, window_grades):
    base = forward_coverage(rows)
    scored = forward_coverage(scoring_rows)
    settled = {str(g.get("entry_key")) for g in window_grades if g.get("entry_key")}
    pending_entries = [e for e in window_entries if str(e.get("entry_key")) not in settled]
    main_entries = [e for e in window_entries if e.get("quote_line_type") == "main"]
    two_sided = lambda items: sum(
        bool(e.get("opposite_american_odds")) and bool(e.get("opposite_observed_at"))
        for e in items
    )
    return {
        **base,
        "entries_in_window": len(window_entries),
        "settled_grades_in_window": len(window_grades),
        "pending_entries_in_window": len(pending_entries),
        "main_line_entries_in_window": len(main_entries),
        "two_sided_entries_in_window": two_sided(window_entries),
        "pending_main_line_entries_in_window": sum(
            e.get("quote_line_type") == "main" for e in pending_entries
        ),
        "pending_two_sided_entries_in_window": two_sided(pending_entries),
        "missing_entry_no_vig_rows": len(rows) - len(scoring_rows),
        "scoring_rows": scored["rows"],
        "scoring_games": scored["games"],
        "scoring_by_sport": scored["by_sport"],
        "scoring_by_direction": scored["by_direction"],
        "scoring_with_clv": scored["with_clv"],
    }


def evaluate_shadow(entries, grades, events, lock, dry_run=False):
    """Score A/B/C on the same locked, settled forward rows."""
    weights = shadow_weights(lock)
    window_entries, window_grades = select_shadow_window(entries, grades, lock)
    rows, counts = build_forward_rows(window_entries, window_grades, events)
    scoring_rows = [row for row in rows if row.get("p_a") is not None]
    coverage = _shadow_coverage(rows, scoring_rows, window_entries, window_grades)
    minimums = lock.get("minimums") or {}
    min_games = int(minimums.get("minimum_games", 10))
    min_rows = int(minimums.get("minimum_rows", 50))
    pref_games = int(minimums.get("preferred_games", 30))
    pref_rows = int(minimums.get("preferred_rows", 100))
    nfl_target = int(minimums.get("nfl_rows_target", 10))
    under_target = int(minimums.get("under_rows_target", 10))
    scoring_games = coverage["scoring_games"]
    scoring_count = coverage["scoring_rows"]
    nfl_rows = coverage["scoring_by_sport"].get("NFL", 0)
    under_rows = coverage["scoring_by_direction"].get("under", 0)
    minimum_met = scoring_games >= min_games and scoring_count >= min_rows
    preferred_met = scoring_games >= pref_games and scoring_count >= pref_rows
    gaps = {
        "minimum_met": minimum_met,
        "preferred_met": preferred_met,
        "needed_for_minimum": {
            "games": max(0, min_games - scoring_games),
            "rows": max(0, min_rows - scoring_count),
        },
        "needed_for_preferred": {
            "games": max(0, pref_games - scoring_games),
            "rows": max(0, pref_rows - scoring_count),
        },
        "nfl_rows": nfl_rows,
        "nfl_rows_target": nfl_target,
        "under_rows": under_rows,
        "under_rows_target": under_target,
        "thin_segments": [
            name for name, value, target in (
                ("NFL", nfl_rows, nfl_target),
                ("under", under_rows, under_target),
            )
            if value < target
        ],
    }
    if dry_run:
        status = "SHADOW_DRY_RUN_OK"
        model_results = {}
        sufficient = False
    elif scoring_count == 0:
        status = "SHADOW_WAITING_FOR_SETTLED_ROWS"
        model_results = {}
        sufficient = False
    elif not minimum_met:
        status = "INSUFFICIENT_SHADOW_COVERAGE"
        model_results = {}
        sufficient = False
    else:
        status = "SHADOW_PREFERRED_COVERAGE_MET" if preferred_met else "SHADOW_MINIMUM_COVERAGE_MET"
        model_results = _annotate_entry_roi(model_report(scoring_rows, weights))
        sufficient = True
    return {
        "label": "FORWARD_SHADOW_TEST",
        "status": status,
        "weights": weights,
        "minimums": {
            "minimum_games": min_games,
            "minimum_rows": min_rows,
            "preferred_games": pref_games,
            "preferred_rows": pref_rows,
            "nfl_rows_target": nfl_target,
            "under_rows_target": under_target,
        },
        "coverage": coverage,
        "build_counts": counts,
        "minimum_met": minimum_met,
        "preferred_met": preferred_met,
        "sufficient_for_shadow_score": sufficient,
        "gaps": gaps,
        "model_results": model_results,
    }


def build_shadow_report(store, lock, now=None, dry_run=False):
    now = now or dt.datetime.now(UTC)
    shadow_weights(lock)
    start_iso = stamp(lock.get("start"))
    if not start_iso:
        raise ValueError("Invalid shadow start time")
    entries, grades = read_forward_window(store, start_iso.isoformat())
    window_entries, window_grades = select_shadow_window(entries, grades, lock)
    graded_keys = {str(grade["entry_key"]) for grade in window_grades}
    graded_entries = [entry for entry in window_entries if str(entry.get("entry_key")) in graded_keys]
    events = []
    history_counts = {}
    if not dry_run and graded_entries:
        events, history_counts = read_shadow_events(store, graded_entries)
    result = evaluate_shadow(window_entries, window_grades, events, lock, dry_run=dry_run)
    # Keep only the original window inputs here; evaluate_shadow already filtered.
    report = {
        "schema": "betting-opportunity-forward-shadow-v1",
        "generated_at": now.isoformat(),
        "label": "FORWARD_SHADOW_TEST",
        "status": result["status"],
        "lock": {
            "version": lock.get("version"),
            "start": lock.get("start"),
            "settled_from": lock.get("settled_from"),
            "window_rule": lock.get("window_rule"),
            "sports": lock.get("sports"),
            "source_tables": lock.get("source_tables"),
            "write_rule": lock.get("write_rule"),
            "no_tuning": lock.get("no_tuning"),
        },
        "frozen_weights": result["weights"],
        "entry_snapshot": {
            "policy": "Entry-time probabilities and picks use only immutable forward entry fields: own price, contemporaneous opposite price, forecast/board times, and stored frozen model probability. Closing quotes and grades are used only after picks are fixed.",
            "sources": ["american_odds", "opposite_american_odds", "observed_at", "opposite_observed_at", "forecast_at", "board_fetched_at", "tipoff", "win_probability", "push_probability"],
            "no_new_writes": True,
        },
        "minimums": result["minimums"],
        "coverage": result["coverage"],
        "build_counts": result["build_counts"],
        "history_counts": history_counts,
        "minimum_met": result["minimum_met"],
        "preferred_met": result["preferred_met"],
        "sufficient_for_shadow_score": result["sufficient_for_shadow_score"],
        "gaps": result["gaps"],
        "model_results": result["model_results"],
        "limits": [
            "Research shadow test only. No bets, no promotion, no UI or ranking change.",
            "All model rows use the same settled scoring rows with entry-time no-vig available for A and C.",
            "Model B is scored on the same common rows, not on rows missing an opposite entry price.",
            "Rules, inputs and blend weights are frozen. No tuning on shadow rows.",
            "Small groups are descriptive only. No edge, accuracy or profitability claim is made from small samples.",
            "Closing-line value is a diagnostic and is reported only where a later fresh same-line close matched.",
        ],
    }
    if dry_run:
        report["note"] = "Dry run only: coverage and lock configuration were checked; no shadow score was evaluated."
    elif result["status"] == "SHADOW_WAITING_FOR_SETTLED_ROWS":
        report["note"] = "No verified settled main-line rows exist at or after the locked start yet."
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description="Read-only weekly forward shadow score for A/B/C research")
    parser.add_argument("--mode", choices=("report", "dry_run"), default="report")
    parser.add_argument("--lock", default=str(LOCK_PATH), help="Path to the forward shadow lock JSON")
    parser.add_argument("--out", default="", help="Write aggregate JSON report to this path")
    args = parser.parse_args(argv)
    lock = load_shadow_lock(args.lock)
    store = PrivateStore(
        os.environ.get("SUPABASE_URL", "https://sztsnosjypcokgwpquxx.supabase.co"),
        os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "") or os.environ.get("GAME_CAPTURE_SERVICE_ROLE_KEY", ""),
    )
    report = build_shadow_report(store, lock, dry_run=args.mode == "dry_run")
    if args.out:
        destination = Path(args.out)
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(json.dumps(report, indent=2, sort_keys=False) + "\n")
        print("SHADOW_REPORT_WRITTEN", str(destination))
    summary = {
        "status": report["status"],
        "entries_in_window": report["coverage"]["entries_in_window"],
        "settled_grades_in_window": report["coverage"]["settled_grades_in_window"],
        "scoring_rows": report["coverage"]["scoring_rows"],
        "scoring_games": report["coverage"]["scoring_games"],
        "minimum_met": report["minimum_met"],
        "preferred_met": report["preferred_met"],
    }
    print("SHADOW_SUMMARY", json.dumps(summary, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (StoreUnavailable, ValueError) as exc:
        print("SHADOW_ERROR", str(exc))
        raise SystemExit(2)
