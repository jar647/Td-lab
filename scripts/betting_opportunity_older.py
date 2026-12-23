"""Capped read-only older Propline pull and Model A closing baseline.

No frozen engine forecasts exist before 2026-12-08, so older games can only
test Model A (closing no-vig) and can not test B or C. This module writes no
Supabase rows and emits only aggregate JSON, with no raw prices.
"""
from __future__ import annotations

import argparse
import collections
import datetime as dt
import json
import os
from pathlib import Path

from scripts.betting_opportunity_backtest import (
    CLOSING_MAX_AGE,
    build_paired_rows,
    closing_pair,
    coverage_summary,
    evaluate_closing,
    event_grade,
    model_report,
    valid_odds,
)
from scripts.betting_opportunity_research import (
    SUPABASE_DEFAULT,
    _merge_events,
    load_frozen_rows,
    load_lock,
    local_coverage,
    probe_store,
    read_forward_tables,
    read_store_events,
    select_final_events,
)
from scripts.propline_history import HistoryAPI, closing_rows, grade_rows
from scripts.propline_price_benchmark import SPORT, market_identity
from scripts.propline_provider import MARKETS, ProviderUnavailable, stamp
from scripts.propline_store import PrivateStore, StoreUnavailable, UTC

ROOT = Path(__file__).resolve().parents[1]
MAX_OLDER_PROPLINE_CALLS = 600
OLDER_DATE_FROM = "2026-11-01"
OLDER_DATE_TO = "2026-12-17"
OLDER_WINDOW_DAYS = 7


def parse_older_range(date_from, date_to):
    if not date_from or not date_to:
        raise ValueError("Both date_from and date_to are required")
    try:
        start = dt.date.fromisoformat(date_from)
        end = dt.date.fromisoformat(date_to)
    except (TypeError, ValueError):
        raise ValueError("Dates must be YYYY-MM-DD") from None
    if end < start:
        raise ValueError("date_to must be on or after date_from")
    if (end - start).days + 1 > 366:
        raise ValueError("Date range must be at most 366 days")
    return start, end


def split_date_windows(date_from, date_to, days=OLDER_WINDOW_DAYS):
    start, end = parse_older_range(date_from, date_to)
    if days < 1:
        raise ValueError("Window size must be positive")
    windows = []
    cursor = start
    while cursor <= end:
        last = min(end, cursor + dt.timedelta(days=days - 1))
        windows.append((cursor.isoformat(), last.isoformat()))
        cursor = last + dt.timedelta(days=1)
    return windows


def fetch_older_propline_events(
    api_key,
    events_per_sport,
    date_from,
    date_to,
    call_cap,
    now=None,
    max_cycles=20,
):
    """Read older final events in capped round-robin date windows.

    Each event costs two calls (closing odds and results). Each window/sport
    page costs one scores call. The shared API object enforces the hard cap.
    No raw quotes are returned in the summary or written to an artifact.
    """
    now = now or dt.datetime.now(UTC)
    windows = split_date_windows(date_from, date_to)
    summary = {
        "enabled": bool(api_key),
        "mode": "older_pull",
        "events_per_sport": events_per_sport,
        "date_from": date_from,
        "date_to": date_to,
        "call_cap": call_cap,
        "provider_requests": 0,
        "calls_used": 0,
        "events_selected": 0,
        "events_checked": 0,
        "events_fetched": 0,
        "events_usable": 0,
        "closing_player_quotes": 0,
        "graded_outcomes": 0,
        "cycles_run": 0,
        "stopped_reason": None,
        "by_sport": {},
        "windows": [
            {
                "date_from": start,
                "date_to": end,
                "scores_final_events": {},
                "events_selected": 0,
                "events_checked": 0,
                "events_usable": 0,
                "closing_player_quotes": 0,
                "graded_outcomes": 0,
                "errors": [],
            }
            for start, end in windows
        ],
        "errors": [],
    }
    if not api_key:
        summary["stopped_reason"] = "missing_api_key"
        summary["errors"].append("PROPLINE_API_KEY not set")
        return [], summary
    if not 1 <= events_per_sport <= 8:
        summary["stopped_reason"] = "invalid_events_per_sport"
        summary["errors"].append("events_per_sport must be between 1 and 8")
        return [], summary
    if not 1 <= call_cap <= MAX_OLDER_PROPLINE_CALLS:
        summary["stopped_reason"] = "invalid_call_cap"
        summary["errors"].append("call_cap must be between 1 and 600")
        return [], summary
    for sport in SPORT.values():
        summary["by_sport"][sport] = {
            "scores_final_events": 0,
            "events_selected": 0,
            "events_checked": 0,
            "closing_player_quotes": 0,
            "graded_outcomes": 0,
            "events_usable": 0,
        }
    events = []
    api = HistoryAPI(api_key, call_cap)
    done = set()
    stop_reason = None
    window_stats = {
        (item["date_from"], item["date_to"]): item
        for item in summary["windows"]
    }
    try:
        for cycle in range(max_cycles):
            any_work = False
            for start, end in windows:
                if stop_reason:
                    break
                ws = window_stats[(start, end)]
                for sport in SPORT.values():
                    if stop_reason:
                        break
                    if api.calls >= call_cap:
                        stop_reason = "call_cap_reached"
                        break
                    key = (start, end, sport)
                    if key in done:
                        continue
                    offset = cycle * events_per_sport
                    if offset > 500:
                        done.add(key)
                        continue
                    try:
                        scores = api.get(
                            "/sports/" + sport + "/scores",
                            date_from=start,
                            date_to=end,
                        )
                    except ProviderUnavailable as exc:
                        message = "%s..%s %s scores: %s" % (start, end, sport, exc)
                        summary["errors"].append(message)
                        ws["errors"].append(message)
                        done.add(key)
                        if api.calls >= call_cap:
                            stop_reason = "call_cap_reached"
                        elif "budget" in str(exc).lower():
                            stop_reason = "provider_budget_or_reserve"
                        continue
                    if not isinstance(scores, list):
                        message = "%s..%s %s: malformed scores" % (start, end, sport)
                        summary["errors"].append(message)
                        ws["errors"].append(message)
                        done.add(key)
                        continue
                    candidates, total_available = select_final_events(
                        scores,
                        now,
                        events_per_sport,
                        date_from=start,
                        date_to=end,
                        offset=offset,
                    )
                    ws["scores_final_events"][sport] = max(
                        ws["scores_final_events"].get(sport, 0),
                        total_available,
                    )
                    summary["by_sport"][sport]["scores_final_events"] = max(
                        summary["by_sport"][sport]["scores_final_events"],
                        total_available,
                    )
                    if not candidates:
                        done.add(key)
                        continue
                    any_work = True
                    for event in candidates:
                        if api.calls + 2 > call_cap:
                            stop_reason = "call_cap_reached"
                            break
                        ws["events_selected"] += 1
                        summary["events_selected"] += 1
                        sport_summary = summary["by_sport"][sport]
                        sport_summary["events_selected"] += 1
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
                            message = "%s..%s %s: %s" % (start, end, sport, exc)
                            summary["errors"].append(message)
                            ws["errors"].append(message)
                            if api.calls >= call_cap:
                                stop_reason = "call_cap_reached"
                            elif "budget" in str(exc).lower():
                                stop_reason = "provider_budget_or_reserve"
                            if stop_reason:
                                break
                            continue
                        if not isinstance(closing_data, dict) or not isinstance(results_data, dict):
                            message = "%s..%s %s: malformed event history" % (start, end, sport)
                            summary["errors"].append(message)
                            ws["errors"].append(message)
                            continue
                        closing = closing_rows(sport, closing_data, kickoff)
                        grades = grade_rows(sport, results_data, kickoff)
                        ws["events_checked"] += 1
                        summary["events_checked"] += 1
                        sport_summary["events_checked"] += 1
                        ws["closing_player_quotes"] += len(closing)
                        summary["closing_player_quotes"] += len(closing)
                        sport_summary["closing_player_quotes"] += len(closing)
                        ws["graded_outcomes"] += len(grades)
                        summary["graded_outcomes"] += len(grades)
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
                                "origin": "propline_older_readonly",
                            })
                            ws["events_usable"] += 1
                            summary["events_usable"] += 1
                            summary["events_fetched"] += 1
                            sport_summary["events_usable"] += 1
                    if stop_reason:
                        break
            summary["cycles_run"] = cycle + 1
            if stop_reason:
                break
            if not any_work:
                stop_reason = "all_events_paged"
                break
    finally:
        summary["provider_requests"] = api.calls
        summary["calls_used"] = api.calls
        if api.quota:
            summary["quota"] = api.quota
    summary["stopped_reason"] = stop_reason or "max_cycles_reached"
    return events, summary


def build_closing_baseline_rows(events, start=None, end=None):
    """Build Model A-only rows from exact two-sided main-line closing quotes."""
    counts = collections.Counter()
    rows = []
    start_stamp = stamp(start) if start else None
    end_stamp = stamp(end) if end else None
    for event in events or []:
        counts["events"] += 1
        provider_sport = event.get("sport")
        league = next((name for name, code in SPORT.items() if code == provider_sport), None)
        if not league:
            counts["unsupported_sport"] += 1
            continue
        kickoff = stamp(event.get("commence_time"))
        if not kickoff:
            counts["invalid_time"] += 1
            continue
        if start_stamp and kickoff < start_stamp:
            counts["outside_window"] += 1
            continue
        if end_stamp and kickoff >= end_stamp:
            counts["outside_window"] += 1
            continue
        supported = set(MARKETS[provider_sport].values()) - {"anytime_td", "first_td"}
        groups = collections.defaultdict(set)
        for quote in event.get("closing") or []:
            if not isinstance(quote, dict):
                continue
            if quote.get("line_type") != "main":
                counts["non_main_quote"] += 1
                continue
            if quote.get("is_stale") is not False:
                counts["stale_quote"] += 1
                continue
            if not valid_odds(quote.get("price")):
                counts["invalid_price"] += 1
                continue
            identity = market_identity(quote, provider_sport)
            if not identity:
                continue
            market, player, side, line = identity
            if market not in supported:
                continue
            groups[(market, player, line)].add(side)
        event_rows = 0
        for (market, player, line), sides in sorted(groups.items()):
            if not {"over", "under"} <= sides:
                counts["missing_opposite_price"] += 1
                continue
            counts["paired_props"] += 1
            for side in ("over", "under"):
                identity = (market, player, side, line)
                pair, reason = closing_pair(
                    event,
                    provider_sport,
                    identity,
                    kickoff,
                    kickoff - CLOSING_MAX_AGE,
                )
                if not pair:
                    counts[reason] += 1
                    continue
                grade = event_grade(event, provider_sport, identity, kickoff)
                if not grade:
                    counts["unverified_grade"] += 1
                    continue
                rows.append({
                    "sport": league,
                    "gameId": str(event.get("provider_event_id")),
                    "gameKey": league + ":" + str(event.get("provider_event_id")),
                    "playerId": player,
                    "player": player,
                    "market": market,
                    "side": side,
                    "direction": side,
                    "line": line,
                    "modelVersion": "market-closing-no-vig",
                    "matchupScore": None,
                    "capturedAt": (kickoff - CLOSING_MAX_AGE).isoformat(),
                    "kickoff": kickoff.isoformat(),
                    "outcome": grade,
                    "pushProbability": 0.0,
                    "modelWinProbability": None,
                    "p_a": min(1.0, max(0.0, pair["no_vig_side"])),
                    "p_b": None,
                    "recordedPrice": pair["price"],
                    "oppositePrice": pair["opposite_price"],
                    "overround": pair["overround"],
                    "closingSeen": pair["closing_seen"],
                    "priceSource": "closing",
                    "providerEventId": str(event.get("provider_event_id")),
                })
                event_rows += 1
                counts["matched"] += 1
        if event_rows:
            counts["events_with_rows"] += 1
    return rows, dict(counts)


def forward_entry_breakdown(entries):
    """Aggregate forward entry fields without returning raw prices."""
    entries = list(entries or [])
    by_sport_line = collections.defaultdict(collections.Counter)
    by_market_line = collections.defaultdict(collections.Counter)
    by_direction_line = collections.defaultdict(collections.Counter)
    for entry in entries:
        sport = str(entry.get("sport") or "unknown")
        line_type = str(entry.get("quote_line_type") or "missing")
        by_sport_line[sport][line_type] += 1
        by_market_line[str(entry.get("market") or "unknown")][line_type] += 1
        by_direction_line[str(entry.get("side") or "unknown")][line_type] += 1
    tipoffs = sorted(str(entry.get("tipoff")) for entry in entries if entry.get("tipoff"))
    return {
        "entries": len(entries),
        "by_quote_line_type": dict(sorted(collections.Counter(
            str(entry.get("quote_line_type") or "missing") for entry in entries
        ).items())),
        "by_sport_line_type": {key: dict(sorted(value.items())) for key, value in sorted(by_sport_line.items())},
        "by_market_line_type": {key: dict(sorted(value.items())) for key, value in sorted(by_market_line.items())},
        "by_direction_line_type": {key: dict(sorted(value.items())) for key, value in sorted(by_direction_line.items())},
        "with_opposite_quote": sum(bool(entry.get("opposite_american_odds")) for entry in entries),
        "with_opposite_by_line_type": dict(sorted(collections.Counter(
            str(entry.get("quote_line_type") or "missing")
            for entry in entries if entry.get("opposite_american_odds")
        ).items())),
        "first_tipoff": tipoffs[0] if tipoffs else None,
        "last_tipoff": tipoffs[-1] if tipoffs else None,
    }


def build_older_report(args, now=None):
    now = now or dt.datetime.now(UTC)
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

    propline_events, propline_summary = fetch_older_propline_events(
        os.environ.get("PROPLINE_API_KEY", ""),
        args.propline_events,
        args.propline_date_from,
        args.propline_date_to,
        args.propline_call_cap,
        now=now,
    )
    events, origin_counts = _merge_events(store_events, propline_events)

    start_date, end_date = parse_older_range(args.propline_date_from, args.propline_date_to)
    start_stamp = dt.datetime.combine(start_date, dt.time.min, tzinfo=UTC).isoformat()
    end_stamp = dt.datetime.combine(end_date + dt.timedelta(days=1), dt.time.min, tzinfo=UTC).isoformat()
    baseline_rows, baseline_counts = build_closing_baseline_rows(
        events,
        start=start_stamp,
        end=end_stamp,
    )
    a_report = model_report(baseline_rows, {}) if baseline_rows else {}

    paired_rows, pair_counts = build_paired_rows(raw_rows, events, nba_games)
    closing = evaluate_closing(paired_rows, load_lock())

    forward_entries = []
    forward_source = {"configured": False, "entries_read": 0, "grades_read": 0}
    if store:
        try:
            entries, grades = read_forward_tables(store, max(50, min(5000, args.max_forward_entries)))
            forward_entries = entries
            forward_source = {
                "configured": True,
                "entries_read": len(entries),
                "grades_read": len(grades),
            }
        except StoreUnavailable as exc:
            forward_source = {"configured": True, "error": str(exc)}

    report = {
        "schema": "betting-opportunity-older-v1",
        "generated_at": now.isoformat(),
        "label": "OLDER_CLOSING_BASELINE_RESEARCH_ONLY",
        "status": "OLDER_CLOSING_BASELINE_RESEARCH_ONLY",
        "warnings": [
            "No frozen engine forecasts exist before 2026-12-08. Older games test Model A only and give a market baseline; they cannot test B or C.",
            "Closing-price study uses recorded closing prices, not executable entry prices. No entry-price ROI claim is made.",
            "Small groups are descriptive only. No significance, accuracy, edge or profitability claim is made from this research output.",
            "Research only. No bets, no promotion, no UI or ranking change.",
            "No raw prices, keys or row-level quotes are written to this aggregate artifact.",
        ],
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
            "forward_entry_breakdown": forward_entry_breakdown(forward_entries),
            "forward_source": forward_source,
        },
        "older_closing_baseline": {
            "label": "MODEL_A_CLOSING_PRICE_BASELINE",
            "date_from": start_date.isoformat(),
            "date_to": end_date.isoformat(),
            "forecast_availability": (
                "No frozen engine forecasts exist before 2026-12-08. "
                "This baseline is Model A only from closing no-vig. It cannot test B or C."
            ),
            "coverage": coverage_summary(baseline_rows),
            "build_counts": baseline_counts,
            "model_a": a_report.get("A") if a_report else {"available": False, "reason": "no baseline rows"},
        },
        "closing_price_research": closing,
        "limits": [
            "Model A uses exact same-event, same-player, same-market, same-side, same-main-line two-sided closing prices. Missing or ambiguous sides are excluded, never filled.",
            "Older games before 2026-12-08 have no frozen engine forecast, so B and C are unavailable there. B and C appear only in the forecast-matched closing study where forecasts exist.",
            "Closing prices are not executed entry prices. CLV is unavailable in this baseline.",
            "Pushes settle as 0 in ROI.",
            "Small groups are descriptive only. No edge or profitability claim is made.",
        ],
    }
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description="Capped read-only older Propline A-only closing baseline")
    parser.add_argument("--propline-date-from", default=OLDER_DATE_FROM)
    parser.add_argument("--propline-date-to", default=OLDER_DATE_TO)
    parser.add_argument("--propline-events", type=int, default=8, help="Events per sport per paging cycle (1-8)")
    parser.add_argument("--propline-call-cap", type=int, default=MAX_OLDER_PROPLINE_CALLS, help="Hard call cap (1-600)")
    parser.add_argument("--max-store-events", type=int, default=100)
    parser.add_argument("--max-forward-entries", type=int, default=500)
    parser.add_argument("--out", default="")
    args = parser.parse_args(argv)
    try:
        parse_older_range(args.propline_date_from, args.propline_date_to)
    except ValueError as exc:
        parser.error(str(exc))
    if not 1 <= args.propline_events <= 8:
        parser.error("--propline-events must be between 1 and 8")
    if not 1 <= args.propline_call_cap <= MAX_OLDER_PROPLINE_CALLS:
        parser.error("--propline-call-cap must be between 1 and 600")
    if not 0 <= args.max_store_events <= 100:
        parser.error("--max-store-events must be between 0 and 100")
    report = build_older_report(args)
    if args.out:
        destination = Path(args.out)
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(json.dumps(report, indent=2, sort_keys=False) + "\n")
        print("AGGREGATE_REPORT_WRITTEN", str(destination))
    baseline = report["older_closing_baseline"]
    pull = report["coverage"]["propline_readonly_pull"]
    closing = report["closing_price_research"]["coverage"]
    summary = {
        "status": report["status"],
        "schema": report["schema"],
        "propline_calls": pull.get("calls_used"),
        "propline_calls_cap": pull.get("call_cap"),
        "propline_stopped_reason": pull.get("stopped_reason"),
        "events_checked": pull.get("events_checked"),
        "events_usable": pull.get("events_usable"),
        "older_baseline_rows": baseline["coverage"]["rows"],
        "older_baseline_games": baseline["coverage"]["games"],
        "training_rows": closing["training"]["rows"],
        "holdout_rows": closing["holdout"]["rows"],
    }
    print("OLDER_SUMMARY", json.dumps(summary, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (StoreUnavailable, ProviderUnavailable) as exc:
        print("OLDER_ERROR", str(exc))
        raise SystemExit(2)
