"""Read-only research runner for the A/B/C player-prop backtest.

Modes:
  local   - inspect public frozen forecasts only; no network or secret needed
  probe   - capped read-only check of Supabase metadata and Propline history
  report  - read private history/forward tables, optional small Propline pull,
            then run the locked closing-price A/B/C study and forward evidence

No raw prices, keys, or row-level quotes are printed or written to artifacts.
Only aggregate research output is produced.
"""
from __future__ import annotations

import argparse
import collections
import datetime as dt
import json
import os
import sys
import urllib.parse
from pathlib import Path

from scripts.betting_opportunity_backtest import (
    BLEND_GRID,
    MODEL_NAMES,
    build_forward_rows,
    build_paired_rows,
    evaluate_closing,
    evaluate_forward,
    fit_blend_weights,
    forward_coverage,
    coverage_summary,
    split_train_holdout,
)
from scripts.propline_history import HistoryAPI, closing_rows, grade_rows
from scripts.propline_provider import MARKETS, ProviderUnavailable, reserve_reached, stamp
from scripts.propline_price_benchmark import SPORT, THRESHOLD, candidate_identity, first_forecasts
from scripts.propline_store import PrivateStore, StoreUnavailable, UTC

ROOT = Path(__file__).resolve().parents[1]
LOCK_PATH = ROOT / "research" / "betting_opportunity_holdout.json"
SUPABASE_DEFAULT = "https://sztsnosjypcokgwpquxx.supabase.co"
MAX_REPORT_PROPLINE_CALLS = 250
MAX_WINDOW_DAYS = 31
BACKTEST_TABLES = (
    "prop_shop_odds_history_events",
    "prop_shop_odds_forward_entries",
    "prop_shop_odds_forward_grades",
)


def load_lock(path= LOCK_PATH):
    return json.loads(Path(path).read_text())


def load_frozen_rows(root=ROOT):
    files = (
        "data/recommendations/full_scale_candidate_learning.json",
        "data/recommendations/nba_candidate_learning.json",
        "data/recommendations/nfl_candidate_learning.json",
    )
    rows = []
    sources = {}
    for name in files:
        data = json.loads((Path(root) / name).read_text())
        part = data.get("rows", [])
        sources[name] = len(part)
        rows.extend(part)
    return rows, sources


def local_coverage(raw_rows, thresholds=None):
    thresholds = thresholds or THRESHOLD
    first = list(first_forecasts(list(raw_rows)))
    qualified = []
    supported = []
    unsupported = collections.Counter()
    for row in first:
        if row.get("eligible") is not True or row.get("reviewRequired") is not False:
            continue
        score = row.get("score")
        if not isinstance(score, (int, float)) or isinstance(score, bool):
            continue
        if not (thresholds[row["sport"]] <= score <= 100):
            continue
        qualified.append(row)
        identity = candidate_identity(row)
        if identity:
            supported.append((row, identity))
        else:
            unsupported[(row.get("sport"), row.get("market"))] += 1
    return {
        "raw_rows": len(raw_rows),
        "first_frozen_forecasts": len(first),
        "qualified_frozen_forecasts": len(qualified),
        "supported_standard_prop_mainline_candidates": len(supported),
        "by_sport_supported": dict(sorted(collections.Counter(row["sport"] for row, _ in supported).items())),
        "by_market_supported": dict(sorted(collections.Counter(identity[0] for _, identity in supported).items())),
        "unsupported_examples": [
            {"sport": sport, "market": market, "rows": count}
            for (sport, market), count in unsupported.most_common(12)
        ],
        "note": "Local files contain frozen forecasts and outcomes, but no standard player-prop closing quotes.",
    }


def _read_all(store, table, select, order, max_rows=20000, page=500):
    rows = []
    for offset in range(0, max_rows, page):
        query = urllib.parse.urlencode({
            "select": select,
            "order": order,
            "limit": page,
            "offset": offset,
        })
        batch = store._request(table + "?" + query)
        if not isinstance(batch, list) or len(batch) > page:
            raise StoreUnavailable("Invalid private research page")
        rows.extend(batch)
        if len(batch) < page:
            return rows
    return rows


def probe_store(store):
    report = {}
    selects = {
        "prop_shop_odds_history_events": "sport,provider_event_id,commence_time",
        "prop_shop_odds_forward_entries": "entry_key,sport,observed_at,tipoff,quote_line_type",
        "prop_shop_odds_forward_grades": "entry_key,grade,resolved_at",
    }
    for table, select in selects.items():
        try:
            query = urllib.parse.urlencode({"select": select, "limit": 3})
            rows = store._request(table + "?" + query)
            report[table] = {
                "readable": isinstance(rows, list),
                "sample_rows": len(rows) if isinstance(rows, list) else 0,
            }
        except StoreUnavailable as exc:
            report[table] = {"readable": False, "error": str(exc)}
    return report


def read_store_events(store, max_per_sport):
    events = []
    counts = collections.Counter()
    for sport in SPORT.values():
        try:
            query = urllib.parse.urlencode({
                "select": "sport,provider_event_id,home,away,commence_time",
                "sport": "eq." + sport,
                "order": "commence_time.desc",
                "limit": max_per_sport,
            })
            metadata = store._request("prop_shop_odds_history_events?" + query)
        except StoreUnavailable as exc:
            counts["metadata_error_" + str(exc)] += 1
            continue
        if not isinstance(metadata, list):
            counts["metadata_invalid"] += 1
            continue
        counts["metadata_rows_%s" % sport] = len(metadata)
        for event in metadata:
            counts["events_tried"] += 1
            eid = str(event.get("provider_event_id"))
            q = urllib.parse.urlencode({
                "select": "closing,grades",
                "sport": "eq." + sport,
                "provider_event_id": "eq." + eid,
            })
            try:
                rows = store._request("prop_shop_odds_history_events?" + q)
            except StoreUnavailable:
                counts["event_read_error"] += 1
                continue
            if not isinstance(rows, list) or len(rows) != 1:
                counts["event_missing_or_ambiguous"] += 1
                continue
            row = rows[0]
            events.append({
                "sport": event.get("sport") or sport,
                "provider_event_id": eid,
                "home": event.get("home"),
                "away": event.get("away"),
                "commence_time": event.get("commence_time"),
                "closing": row.get("closing") or [],
                "grades": row.get("grades") or [],
                "origin": "supabase_history",
            })
            counts["events_loaded"] += 1
    return events, dict(counts)


def parse_window(date_from, date_to):
    if not date_from and not date_to:
        return None
    if not date_from or not date_to:
        raise ValueError("Both date_from and date_to are required")
    try:
        start = dt.date.fromisoformat(date_from)
        end = dt.date.fromisoformat(date_to)
    except (TypeError, ValueError):
        raise ValueError("Dates must be YYYY-MM-DD") from None
    if end < start:
        raise ValueError("date_to must be on or after date_from")
    if (end - start).days + 1 > MAX_WINDOW_DAYS:
        raise ValueError("Date window must be at most 31 days")
    return start, end


def report_call_cap(events_per_sport, batches):
    """Maximum Propline calls for the report pull: 2 scores calls plus 2 per event."""
    return batches * (2 + 4 * events_per_sport)


def select_final_events(scores, now, limit, days=None, date_from=None, date_to=None, offset=0):
    """Select final events in an optional UTC date window, newest first, with offset paging."""
    if limit < 0 or offset < 0:
        raise ValueError("limit and offset must be non-negative")
    window = parse_window(date_from, date_to)
    valid = []
    for event in scores or []:
        if not isinstance(event, dict) or event.get("status") != "final":
            continue
        eid = str(event.get("id") or "")
        start = stamp(event.get("commence_time"))
        if not eid.isdigit() or not start:
            continue
        if window:
            start_date, end_date = window
            earliest = dt.datetime.combine(start_date, dt.time.min, tzinfo=UTC)
            end_exclusive = dt.datetime.combine(end_date + dt.timedelta(days=1), dt.time.min, tzinfo=UTC)
            if not (earliest <= start < end_exclusive and start <= now):
                continue
        else:
            earliest = now - dt.timedelta(days=days if days is not None else 3)
            if not (earliest < start <= now):
                continue
        valid.append(event)
    valid.sort(key=lambda event: (stamp(event["commence_time"]), str(event["id"])), reverse=True)
    return valid[offset:offset + limit], len(valid)


def fetch_propline_events(api_key, events_per_sport, days, now=None, date_from="", date_to="", offset=0, batches=1):
    """Small capped read-only historical check. Never prints or stores raw quotes."""
    now = now or dt.datetime.now(UTC)
    events = []
    summary = {
        "enabled": bool(api_key),
        "events_per_sport": events_per_sport,
        "days": days,
        "date_from": date_from or None,
        "date_to": date_to or None,
        "offset": offset,
        "batches_requested": batches,
        "batches_run": 0,
        "provider_requests": 0,
        "events_fetched": 0,
        "closing_player_quotes": 0,
        "graded_outcomes": 0,
        "by_sport": {},
        "errors": [],
    }
    if not api_key:
        summary["errors"].append("PROPLINE_API_KEY not set")
        return events, summary
    if events_per_sport <= 0:
        return events, summary
    try:
        parse_window(date_from, date_to)
    except ValueError as exc:
        summary["errors"].append(str(exc))
        return events, summary
    if batches < 1 or batches > 5:
        summary["errors"].append("batches must be between 1 and 5")
        return events, summary
    if report_call_cap(events_per_sport, batches) > MAX_REPORT_PROPLINE_CALLS:
        summary["errors"].append("Batch request ceiling exceeds safe cap")
        return events, summary
    for sport in SPORT.values():
        summary["by_sport"][sport] = {
            "scores_final_events": 0,
            "events_selected": 0,
            "events_checked": 0,
            "closing_player_quotes": 0,
            "graded_outcomes": 0,
            "events_usable": 0,
        }
    for batch_index in range(batches):
        batch_offset = offset + batch_index * events_per_sport
        batch_had_candidates = False
        api = HistoryAPI(api_key, 2 + 4 * events_per_sport)
        for sport in SPORT.values():
            sport_summary = summary["by_sport"][sport]
            try:
                params = {"date_from": date_from, "date_to": date_to} if date_from or date_to else {"days_from": days}
                scores = api.get("/sports/" + sport + "/scores", **params)
            except ProviderUnavailable as exc:
                summary["errors"].append(sport + ": " + str(exc))
                continue
            if not isinstance(scores, list):
                summary["errors"].append(sport + ": malformed scores")
                continue
            candidates, total_available = select_final_events(
                scores, now, events_per_sport, days=days,
                date_from=date_from, date_to=date_to, offset=batch_offset,
            )
            sport_summary["scores_final_events"] = max(sport_summary["scores_final_events"], total_available)
            sport_summary["events_selected"] += len(candidates)
            if candidates:
                batch_had_candidates = True
            for event in candidates:
                if reserve_reached(api.quota, now):
                    summary["errors"].append(sport + ": quota reserve reached")
                    break
                eid = str(event["id"])
                kickoff = stamp(event.get("commence_time"))
                try:
                    closing_data = api.get(
                        "/sports/" + sport + "/events/" + eid + "/odds/closing",
                        bookmakers="hardrock",
                        markets=",".join(MARKETS[sport].keys()),
                    )
                    results_data = api.get(
                        "/sports/" + sport + "/events/" + eid + "/results",
                        bookmakers="hardrock",
                        markets=",".join(MARKETS[sport].keys()),
                    )
                except ProviderUnavailable as exc:
                    summary["errors"].append(sport + ": " + str(exc))
                    continue
                if not isinstance(closing_data, dict) or not isinstance(results_data, dict):
                    summary["errors"].append(sport + ": malformed event history")
                    continue
                closing = closing_rows(sport, closing_data, kickoff)
                grades = grade_rows(sport, results_data, kickoff)
                sport_summary["events_checked"] += 1
                sport_summary["closing_player_quotes"] += len(closing)
                sport_summary["graded_outcomes"] += len(grades)
                if closing and grades:
                    events.append({
                        "sport": sport,
                        "provider_event_id": eid,
                        "home": event.get("home_team"),
                        "away": event.get("away_team"),
                        "commence_time": event.get("commence_time"),
                        "closing": closing,
                        "grades": grades,
                        "origin": "propline_readonly",
                    })
                    summary["events_fetched"] += 1
                    sport_summary["events_usable"] += 1
        summary["provider_requests"] += api.calls
        if api.quota:
            summary["quota"] = api.quota
        summary["batches_run"] += 1
        if not batch_had_candidates:
            break
    summary["closing_player_quotes"] = sum(item["closing_player_quotes"] for item in summary["by_sport"].values())
    summary["graded_outcomes"] = sum(item["graded_outcomes"] for item in summary["by_sport"].values())
    summary["next_offset"] = offset + summary["batches_run"] * events_per_sport
    return events, summary


def read_forward_tables(store, max_entries):
    entries = _read_all(
        store,
        "prop_shop_odds_forward_entries",
        "*",
        "entry_key.asc",
        max_rows=max_entries,
    )
    grades = _read_all(
        store,
        "prop_shop_odds_forward_grades",
        "entry_key,grade,resolved_at",
        "entry_key.asc",
        max_rows=max_entries,
    )
    return entries, grades


def _merge_events(*groups):
    merged = {}
    origin_counts = collections.Counter()
    for group in groups:
        for event in group or []:
            key = (str(event.get("sport")), str(event.get("provider_event_id")))
            if key not in merged:
                merged[key] = event
                origin_counts[event.get("origin", "unknown")] += 1
    return list(merged.values()), dict(origin_counts)


def _status(report):
    closing = report["closing_price_research"]
    forward = report["forward_entry_evidence"]
    coverage = closing["coverage"]
    if closing["coverage"]["training"]["rows"] == 0 and closing["coverage"]["holdout"]["rows"] == 0:
        return "BLOCKED_NO_MATCHED_CLOSING_PRICE_ROWS"
    if closing.get("holdout_retired"):
        return "HOLDOUT_RETIRED_DESCRIPTIVE_ONLY_FORWARD_SHADOW_REQUIRED"
    if not closing["sufficient_for_out_of_sample_test"]:
        return "INSUFFICIENT_DATA_FOR_HONEST_OUT_OF_SAMPLE_CLOSING_TEST"
    return "RESEARCH_ONLY_CLOSING_PRICE_STUDY_NO_PROMOTION"


def build_report(args, now=None):
    now = now or dt.datetime.now(UTC)
    lock = load_lock()
    raw_rows, sources = load_frozen_rows(ROOT)
    nbapath = ROOT / "data" / "nba_games.json"
    nba_games = {}
    if nbapath.exists():
        nba_games = {str(game["id"]): game for game in json.loads(nbapath.read_text()).get("games", [])}

    store = None
    store_probe = {"configured": False}
    store_events = []
    store_counts = {}
    store_url = os.environ.get("SUPABASE_URL", SUPABASE_DEFAULT)
    store_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "") or os.environ.get("GAME_CAPTURE_SERVICE_ROLE_KEY", "")
    if store_key:
        try:
            store = PrivateStore(store_url, store_key)
            store_probe = {"configured": True, **probe_store(store)}
        except StoreUnavailable as exc:
            store_probe = {"configured": False, "error": str(exc)}
            store = None
    if store:
        store_events, store_counts = read_store_events(store, args.max_store_events)

    propline_events, propline_summary = fetch_propline_events(
        os.environ.get("PROPLINE_API_KEY", ""),
        args.propline_events,
        args.propline_days,
        now=now,
        date_from=args.propline_date_from,
        date_to=args.propline_date_to,
        offset=args.propline_offset,
        batches=args.propline_batches,
    )
    events, origin_counts = _merge_events(store_events, propline_events)

    paired_rows, pair_counts = build_paired_rows(raw_rows, events, nba_games)
    closing = evaluate_closing(paired_rows, lock)

    weights = closing.get("blend_fit") or {}
    forward_rows = []
    forward_counts = {}
    forward_source = {"configured": False, "entries_read": 0, "grades_read": 0}
    if store:
        try:
            max_entries = max(50, min(5000, args.max_forward_entries))
            entries, grades = read_forward_tables(store, max_entries)
            forward_source = {
                "configured": True,
                "entries_read": len(entries),
                "grades_read": len(grades),
            }
            forward_rows, forward_counts = build_forward_rows(entries, grades, events)
        except StoreUnavailable as exc:
            forward_source = {"configured": True, "error": str(exc)}
    forward = evaluate_forward(forward_rows, weights)
    forward["build_counts"] = forward_counts
    forward["source"] = forward_source

    report = {
        "schema": "betting-opportunity-research-v1",
        "generated_at": now.isoformat(),
        "label": "CLOSING_PRICE_RESEARCH",
        "warnings": [
            "Closing-price study uses recorded closing prices, not executable entry prices. No entry-price ROI claim is made.",
            "Forward entry-price evidence is separate and uses only actually observed two-sided pregame quotes.",
            "No model probability is calibrated. Historical calibration and reliability components stay 0 until an approved out-of-sample record exists.",
            "The old locked block [2026-12-17, 2026-12-22) was read twice: first 2 rows, then 215 rows. It is retired for validation and its numbers are descriptive only, not out-of-sample evidence.",
            "No wagers, no promotion, no production ranking change. Research only.",
        ],
        "decisions": {
            "price_rule": "Closing-price study on historical data with ROI at recorded closing prices. Forward capture evaluated separately as entry-price evidence.",
            "scope": "Main lines only, over and under, Hard Rock Bet only from Propline, NBA and NFL standard player props only; game markets excluded.",
            "model_b_inputs": "Only frozen, time-stamped pregame forecasts and simulator inputs stored at that time. No retrospective input reconstruction.",
            "holdout": "The block [2026-12-17, 2026-12-22) was read twice and is retired for validation. Numbers are descriptive only. Use the forward shadow test locked at 2026-12-24T00:00:00Z.",
            "selection_rules": "Primary: top-ranked side per game for each model. Secondary: all positive-EV sides.",
            "scoring": "EV component 35% with 100 points at 20% EV and 0 at EV<=0; independent projection reliability 25% and historical calibration 10% stay 0 until approved records exist; matchup 20%; workload/role 10%. Research ranking only.",
            "propline_budget": "Small capped read-only pull first. No raw prices logged or uploaded.",
        },
        "holdout_lock": lock,
        "coverage": {
            "local_frozen_forecasts": local_coverage(raw_rows),
            "frozen_sources": sources,
            "private_store_probe": store_probe,
            "store_event_counts": store_counts,
            "propline_readonly_pull": propline_summary,
            "merged_events": {
                "events": len(events),
                "by_origin": origin_counts,
            },
            "forecast_to_closing_join": pair_counts,
            "matched_rows": coverage_summary(paired_rows),
            "forward_build_counts": forward_counts,
        },
        "closing_price_research": closing,
        "forward_entry_evidence": forward,
        "limits": [
            "Pushes settle as 0 in ROI. Model A has no push probability; its EV ranking uses zero push, while actual pushes settle as 0.",
            "Model A uses exact same-event, same-player, same-market, same-side, same-main-line two-sided closing prices. Missing or ambiguous sides are excluded, never filled.",
            "Model B is the independent frozen model probability alone. It is uncalibrated and remains labelled uncalibrated.",
            "Model C is a log-odds blend of A and B. Its market weight is fitted on older training rows only and frozen for the holdout.",
            "C model weights are fit per sport. A sport with no training rows gets no C prediction.",
            "Small groups are descriptive only. No significance, accuracy, edge or profitability claim is made from this research output.",
        ],
    }
    report["status"] = _status(report)
    if report["status"].startswith("INSUFFICIENT"):
        report["recommended_next_step"] = (
            "Do not treat this thin sample as out-of-sample evidence. Use a forward shadow test: "
            "freeze ranked research picks before start, capture main-line Hard Rock prices with both sides, "
            "and grade only after new unseen games complete."
        )
    if closing.get("holdout_retired"):
        report["recommended_next_step"] = (
            "Retire the old holdout for validation and run the weekly read-only forward shadow score "
            "for settled rows from 2026-12-24T00:00:00Z onward."
        )
    return report


def probe_report(args, now=None):
    now = now or dt.datetime.now(UTC)
    raw_rows, sources = load_frozen_rows(ROOT)
    store_url = os.environ.get("SUPABASE_URL", SUPABASE_DEFAULT)
    store_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "") or os.environ.get("GAME_CAPTURE_SERVICE_ROLE_KEY", "")
    store_probe = {"configured": False}
    store_counts = {}
    if store_key:
        try:
            store = PrivateStore(store_url, store_key)
            store_probe = {"configured": True, **probe_store(store)}
            if args.max_store_events > 0:
                _, store_counts = read_store_events(store, min(args.max_store_events, 5))
        except StoreUnavailable as exc:
            store_probe = {"configured": False, "error": str(exc)}
    else:
        store_probe["reason"] = "SUPABASE_SERVICE_ROLE_KEY not set"
    _, propline_summary = fetch_propline_events(
        os.environ.get("PROPLINE_API_KEY", ""),
        args.propline_events,
        args.propline_days,
        now=now,
    )
    return {
        "schema": "betting-opportunity-probe-v1",
        "generated_at": now.isoformat(),
        "status": "PROBE_ONLY_NO_BACKTEST",
        "label": "CLOSING_PRICE_RESEARCH_READ_ONLY_CHECK",
        "coverage": {
            "local_frozen_forecasts": local_coverage(raw_rows),
            "frozen_sources": sources,
            "private_store_probe": store_probe,
            "store_small_event_read": store_counts,
            "propline_readonly_pull": propline_summary,
        },
        "limits": [
            "Probe only. It confirms secret access and historical data shape with small request counts.",
            "No raw prices, keys or row-level quotes are printed or stored in this artifact.",
        ],
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description="Read-only betting opportunity A/B/C research runner")
    parser.add_argument("--mode", choices=("local", "probe", "report"), default="probe")
    parser.add_argument("--propline-events", type=int, default=2, help="Max final events per sport to read from Propline (0-8)")
    parser.add_argument("--propline-days", type=int, default=3, help="Recent score days for the small read-only check (1-30)")
    parser.add_argument("--propline-date-from", default="", help="UTC start date YYYY-MM-DD for a historical window")
    parser.add_argument("--propline-date-to", default="", help="UTC end date YYYY-MM-DD inclusive for a historical window")
    parser.add_argument("--propline-offset", type=int, default=0, help="Pagination offset per sport in date-window results (0-500)")
    parser.add_argument("--propline-batches", type=int, default=1, help="Sequential offset batches per run (1-5)")
    parser.add_argument("--max-store-events", type=int, default=20, help="Max history events per sport to read from Supabase (0-100)")
    parser.add_argument("--max-forward-entries", type=int, default=1000, help="Max forward entries to read (50-5000)")
    parser.add_argument("--out", default="", help="Write aggregate JSON report to this path")
    args = parser.parse_args(argv)
    if not 0 <= args.propline_events <= 8:
        parser.error("--propline-events must be between 0 and 8")
    if not 1 <= args.propline_days <= 30:
        parser.error("--propline-days must be between 1 and 30")
    try:
        parse_window(args.propline_date_from, args.propline_date_to)
    except ValueError as exc:
        parser.error(str(exc))
    if not 0 <= args.propline_offset <= 500:
        parser.error("--propline-offset must be between 0 and 500")
    if not 1 <= args.propline_batches <= 5:
        parser.error("--propline-batches must be between 1 and 5")
    if report_call_cap(args.propline_events, args.propline_batches) > MAX_REPORT_PROPLINE_CALLS:
        parser.error("batch request ceiling exceeds 250 Propline calls")
    if not 0 <= args.max_store_events <= 100:
        parser.error("--max-store-events must be between 0 and 100")

    if args.mode == "local":
        raw_rows, sources = load_frozen_rows(ROOT)
        report = {
            "schema": "betting-opportunity-local-v1",
            "status": "LOCAL_ONLY_NO_PRIVATE_DATA",
            "coverage": {
                "local_frozen_forecasts": local_coverage(raw_rows),
                "frozen_sources": sources,
            },
            "note": "Local repo has frozen forecasts/outcomes but no standard player-prop closing prices. Run probe then report with Actions secrets.",
        }
    elif args.mode == "probe":
        report = probe_report(args)
    else:
        if not args.propline_date_from and not args.propline_date_to and args.propline_days < 30:
            args.propline_days = 30
        report = build_report(args)

    if args.out:
        destination = Path(args.out)
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(json.dumps(report, indent=2, sort_keys=False) + "\n")
        print("AGGREGATE_REPORT_WRITTEN", str(destination))
    summary = {
        "status": report.get("status"),
        "schema": report.get("schema"),
    }
    if "coverage" in report:
        coverage = report["coverage"]
        if "local_frozen_forecasts" in coverage:
            local = coverage["local_frozen_forecasts"]
            summary["local_standard_prop_candidates"] = local.get("supported_standard_prop_mainline_candidates")
        if "propline_readonly_pull" in coverage:
            probe = coverage["propline_readonly_pull"]
            summary["propline_requests"] = probe.get("provider_requests")
            summary["propline_events_fetched"] = probe.get("events_fetched")
            summary["propline_errors"] = probe.get("errors")
        if "private_store_probe" in coverage:
            summary["private_store_readable_tables"] = {
                table: bool(value.get("readable"))
                for table, value in coverage["private_store_probe"].items()
                if isinstance(value, dict) and "readable" in value
            }
        if "matched_rows" in coverage:
            summary["matched_rows"] = coverage["matched_rows"].get("rows")
        if report.get("closing_price_research"):
            closing = report["closing_price_research"]["coverage"]
            summary["training_rows"] = closing["training"]["rows"]
            summary["holdout_rows"] = closing["holdout"]["rows"]
            summary["sufficient_for_out_of_sample_test"] = report["closing_price_research"]["sufficient_for_out_of_sample_test"]
            summary["holdout_status"] = (
                "retired_read_twice_descriptive_only"
                if report["closing_price_research"].get("holdout_retired")
                else ("locked_run_once" if report["closing_price_research"]["holdout_descriptive_only"] else "not_run")
            )
        if report.get("forward_entry_evidence"):
            fwd = report["forward_entry_evidence"]
            summary["forward_rows"] = fwd["coverage"]["rows"]
            summary["forward_sufficient"] = fwd["sufficient_for_entry_price_evidence"]
    print("RESEARCH_SUMMARY", json.dumps(summary, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (StoreUnavailable, ProviderUnavailable) as exc:
        print("RESEARCH_ERROR", str(exc))
        raise SystemExit(2)
