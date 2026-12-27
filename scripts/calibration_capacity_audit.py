"""Read-only calibration capacity audit.

Reports aggregate counts only. It never writes to Supabase, never prints raw
prices or keys, and never changes a model, threshold or pass rule.
"""
from __future__ import annotations

import collections
import datetime as dt
import json
import os
from pathlib import Path

from scripts.propline_forward_entries import TABLE, entry_key, load_forecasts, read_pages
from scripts.propline_forward_grades import GRADES, grade_entry, report
from scripts.propline_price_benchmark import (
    SPORT, THRESHOLD, candidate_identity, first_forecasts, number, stamp,
)
from scripts.propline_store import PrivateStore, StoreUnavailable, UTC

ROOT = Path(__file__).resolve().parents[1]
HISTORY = "prop_shop_odds_history_events"
GAME_FORWARD = "prop_shop_game_forward_markets"
GAME_REF = "prop_shop_historical_game_references"
GAME_FORECASTS = "game_simulator_forecasts"
GAME_GRADES = "game_simulator_grades"


def safe_pages(store, table, select, order, limit=200):
    try:
        return list(read_pages(store, table, {"select": select, "order": order}, limit=limit))
    except StoreUnavailable as exc:
        return {"unavailable": str(exc)}


def public_holdout(holdout):
    keys = (
        "status", "promote", "train_games", "test_games", "train_resolved", "test_resolved",
        "required", "corrected_rows", "raw_brier_game_balanced", "calibrated_brier_game_balanced",
    )
    return {k: holdout.get(k) for k in keys if k in holdout}


def _params(query):
    import urllib.parse
    return urllib.parse.urlencode(query)


def forward_audit(store, now):
    entries = list(read_pages(store, TABLE, {"select": "*", "order": "entry_key.asc"}, limit=200))
    receipts = list(read_pages(store, GRADES, {"select": "entry_key,grade,resolved_at", "order": "entry_key.asc"}, limit=500))
    rows, _ = load_forecasts()
    by_key = {entry_key(r): r for r in first_forecasts(rows) if r.get("gameId")}
    known = {r["entry_key"] for r in receipts}
    missing = [e for e in entries if e["entry_key"] not in known and stamp(e.get("tipoff")) and stamp(e["tipoff"]) < now]
    events = collections.defaultdict(list)
    for e in missing:
        events[SPORT[e["sport"]], str(e["provider_event_id"])].append(e)
    event_rows = {}
    for sport, event_id in events:
        query = {"select": "sport,provider_event_id,commence_time,grades", "sport": "eq." + sport,
                 "provider_event_id": "eq." + event_id}
        result = store._request(HISTORY + "?" + _params(query))
        event_rows[(sport, event_id)] = result[0] if isinstance(result, list) and len(result) == 1 else None
    recoverable = []
    reasons = collections.Counter()
    for e in missing:
        event = event_rows.get((SPORT[e["sport"]], str(e["provider_event_id"])))
        shadow = str(e.get("model_version") or "").startswith("shadow-mainline-")
        receipt, reason = grade_entry(e, None if shadow else by_key.get(e["entry_key"]), event, now)
        reasons[reason] += 1
        if receipt:
            recoverable.append({**receipt, "_entry": e})
    groups = collections.defaultdict(list)
    for e in entries:
        groups[(e["sport"], e["model_version"])].append(e)
    summaries = []
    before = {g["sport"] + "|" + g["model"]: public_holdout(g["calibration_holdout"])
              for g in report(entries, receipts)["groups"]}
    for (sport, version), group in sorted(groups.items()):
        keys = {e["entry_key"] for e in group}
        graded = [e for e in group if e["entry_key"] in known]
        pending = [e for e in group if e["entry_key"] not in known]
        rec = [r for r in recoverable if r["_entry"]["entry_key"] in keys]
        main = [e for e in group if e.get("quote_line_type") == "main"]
        two_sided = [e for e in main if e.get("opposite_american_odds") and e.get("opposite_observed_at")]
        future = [e for e in pending if stamp(e.get("tipoff")) and stamp(e["tipoff"]) >= now]
        due = [e for e in pending if stamp(e.get("tipoff")) and stamp(e["tipoff"]) < now]
        after_receipts = receipts + [{k: r[k] for k in ("entry_key", "grade", "resolved_at")} for r in rec]
        after = {g["sport"] + "|" + g["model"]: public_holdout(g["calibration_holdout"])
                 for g in report(entries, after_receipts)["groups"]}.get(sport + "|" + version)
        summaries.append({
            "sport": sport, "model": version, "entries": len(group),
            "graded": len(graded), "pending": len(pending), "pending_past_tipoff": len(due),
            "pending_future_tipoff": len(future),
            "graded_won": sum(1 for r in receipts if r["entry_key"] in keys and r["grade"] == "won"),
            "graded_lost": sum(1 for r in receipts if r["entry_key"] in keys and r["grade"] == "lost"),
            "graded_push": sum(1 for r in receipts if r["entry_key"] in keys and r["grade"] == "push"),
            "games_all": len({str(e["game_id"]) for e in group}),
            "games_graded": len({str(e["game_id"]) for e in graded}),
            "main_line": len(main), "two_sided_main": len(two_sided),
            "first_tipoff": min((e["tipoff"] for e in group), default=None),
            "last_tipoff": max((e["tipoff"] for e in group), default=None),
            "recoverable_missing_grades": len(rec),
            "holdout_now": before.get(sport + "|" + version),
            "holdout_after_recoverable_grades": after,
        })
    return {
        "entries": len(entries), "receipts": len(receipts), "missing_past_tipoff": len(missing),
        "recoverable_missing_grades": len(recoverable), "recovery_reasons": dict(reasons),
        "groups": summaries,
    }


def scheduled_ledger_map(ledger):
    """Frozen scheduled game forecasts live in the committed CI ledger."""
    out = {}
    for r in (ledger or {}).get("records", []):
        mode = r.get("mode")
        if mode not in ("ui-strength", "ui-fallback", "ui-unanchored", "matchup", "matchup-lineup", "candidate-shadow"):
            continue
        if (r.get("forecast") or {}).get("basis") != "simulated-score-v1":
            continue
        key = str(r.get("key") or "")
        if not key:
            continue
        cohort = "scheduled_candidate" if mode == "candidate-shadow" else "scheduled_primary"
        out[(r.get("sport"), cohort, key)] = r
    return out


def scheduled_graded(row):
    if not row:
        return False
    grade = row.get("grade") or {}
    actual = grade.get("actual") or {}
    return actual.get("home") is not None and actual.get("away") is not None


def game_forward_audit(store, now, ledger=None):
    entries = safe_pages(store, GAME_FORWARD,
                         "entry_key,sport,cohort,model_version,market,game_id,forecast_ref,tipoff,forecast_at",
                         "entry_key.asc")
    if isinstance(entries, dict):
        return entries
    forecasts = safe_pages(store, GAME_FORECASTS, "id,sport,game_id,tipoff,captured_at,model_version,draws,source", "id.asc")
    grades = safe_pages(store, GAME_GRADES, "forecast_id,graded_at,actual_home,actual_away", "forecast_id.asc")
    if isinstance(forecasts, dict) or isinstance(grades, dict):
        return {"entries": len(entries), "forecasts": forecasts, "grades": grades}
    if ledger is None:
        ledger = json.loads((ROOT / "data/game_simulator_learning.json").read_text())
    sched = scheduled_ledger_map(ledger)
    fmap = {str(r["id"]): r for r in forecasts}
    gmap = {str(r["forecast_id"]): r for r in grades}
    groups = collections.defaultdict(list)
    for e in entries:
        groups[(e["sport"], e["model_version"], e["cohort"], e["market"])].append(e)
    out = []
    for (sport, version, cohort, market), group in sorted(groups.items()):
        if cohort == "interactive":
            refs = [str(e["forecast_ref"]) for e in group]
            matched = sum(r in fmap for r in refs)
            graded = sum(r in gmap and gmap[r].get("actual_home") is not None for r in refs)
            pending = sum(1 for e in group if stamp(e.get("tipoff")) and stamp(e["tipoff"]) < now
                          and not (str(e["forecast_ref"]) in gmap and gmap[str(e["forecast_ref"])].get("actual_home") is not None))
        else:
            refs = [str(e["forecast_ref"]) for e in group]
            rows = [sched.get((sport, cohort, r)) for r in refs]
            matched = sum(row is not None for row in rows)
            graded = sum(scheduled_graded(row) for row in rows)
            pending = sum(1 for e, row in zip(group, rows)
                          if stamp(e.get("tipoff")) and stamp(e["tipoff"]) < now and not scheduled_graded(row))
        out.append({
            "sport": sport, "model": version, "cohort": cohort, "market": market,
            "entries": len(group), "unique_games": len({str(e["game_id"]) for e in group}),
            "matched_forecast": matched, "graded": graded,
            "pending_past_tipoff": pending,
        })
    return {"entries": len(entries), "groups": out}


def historical_reference_audit(store):
    refs = safe_pages(store, GAME_REF,
                      "entry_key,sport,game_id,model_version,engine_signature,provider_event_id,spread_ref,total_ref,ml_ref",
                      "entry_key.asc")
    if isinstance(refs, dict):
        return refs
    groups = collections.defaultdict(list)
    for r in refs:
        groups[(r["sport"], r["model_version"], r["engine_signature"])].append(r)
    return {"entries": len(refs), "unique_events": len({(r["sport"], str(r["provider_event_id"])) for r in refs}),
            "groups": [{"sport": sport, "model": version, "engine": engine, "entries": len(g),
                        "spread_pairs": sum(r.get("spread_ref") is not None for r in g),
                        "total_pairs": sum(r.get("total_ref") is not None for r in g),
                        "ml_pairs": sum(r.get("ml_ref") is not None for r in g)}
                       for (sport, version, engine), g in sorted(groups.items())]}


def board_audit(store):
    manifests = safe_pages(store, "prop_shop_odds_board_manifest",
                           "sport,fetched_at,quote_count,chunk_count,event_starts", "sport.asc")
    chunks = safe_pages(store, "prop_shop_odds_board_chunks",
                        "sport,fetched_at,provider_event_id,chunk_index,quote_count",
                        "sport.asc,fetched_at.asc,provider_event_id.asc,chunk_index.asc", limit=500)
    if isinstance(manifests, dict):
        return {"manifest": manifests, "chunks": chunks if isinstance(chunks, dict) else len(chunks)}
    out = {"manifest": [{"sport": m.get("sport"), "fetched_at": m.get("fetched_at"),
                         "quotes": m.get("quote_count"), "chunks": m.get("chunk_count"),
                         "event_starts": len(m.get("event_starts") or [])} for m in manifests]}
    if isinstance(chunks, dict):
        out["chunks"] = chunks
    else:
        out["chunks"] = {
            "rows": len(chunks), "events": len({(c.get("sport"), str(c.get("provider_event_id"))) for c in chunks}),
            "quotes": sum(int(c.get("quote_count") or 0) for c in chunks),
            "by_sport": dict(collections.Counter(c.get("sport") for c in chunks)),
        }
    return out


def history_audit(store):
    # Read only lightweight summary columns. Selecting the closing/grades JSON
    # arrays for all events can exceed the private-store response limit.
    events = safe_pages(store, HISTORY,
                        "sport,provider_event_id,commence_time,closing_quote_count,graded_outcome_count",
                        "sport.asc,provider_event_id.asc", limit=200)
    if isinstance(events, dict):
        return events
    by_sport = collections.Counter()
    earliest = {}
    latest = {}
    with_grades = collections.Counter()
    with_closing = collections.Counter()
    grades = collections.Counter()
    closings = collections.Counter()
    for e in events:
        sp = e.get("sport")
        by_sport[sp] += 1
        t = stamp(e.get("commence_time"))
        if t:
            earliest[sp] = min(earliest.get(sp, t), t)
            latest[sp] = max(latest.get(sp, t), t)
        gc = int(e.get("graded_outcome_count") or 0)
        cc = int(e.get("closing_quote_count") or 0)
        if gc > 0:
            with_grades[sp] += 1
            grades[sp] += gc
        if cc > 0:
            with_closing[sp] += 1
            closings[sp] += cc
    return {
        "events": len(events), "by_sport": dict(by_sport),
        "earliest_commence": {k: v.isoformat() for k, v in earliest.items()},
        "latest_commence": {k: v.isoformat() for k, v in latest.items()},
        "events_with_grades": dict(with_grades),
        "graded_outcomes": dict(grades),
        "events_with_closing": dict(with_closing),
        "closing_quotes": dict(closings),
    }


def local_frozen_audit():
    files = ("full_scale_candidate_learning.json", "nba_candidate_learning.json", "nfl_candidate_learning.json")
    rows = []
    for name in files:
        rows.extend(json.loads((ROOT / "data/recommendations" / name).read_text()).get("rows", []))
    first = first_forecasts(rows)
    groups = collections.defaultdict(list)
    for r in rows:
        groups[(r.get("sport"), r.get("modelVersion"))].append(r)
    out = []
    for (sport, version), group in sorted(groups.items()):
        pregame = []
        for r in group:
            cap, start = stamp(r.get("capturedAt")), stamp(r.get("startsAt"))
            if cap and start and cap < start:
                pregame.append(r)
        outcomes = collections.Counter(str((r.get("outcome") or {}).get("status")) for r in pregame)
        qualified = []
        for r in first_forecasts(group):
            if (r.get("eligible") is True and r.get("reviewRequired") is False
                    and number(r.get("score")) and THRESHOLD.get(r.get("sport"), 101) <= r["score"] <= 100
                    and candidate_identity(r)):
                qualified.append(r)
        dates = sorted({stamp(r.get("startsAt")).date().isoformat() for r in pregame if stamp(r.get("startsAt"))})
        out.append({
            "sport": sport, "model": version, "rows": len(group), "pregame_captured": len(pregame),
            "games": len({str(r.get("gameId")) for r in pregame}),
            "first_game_date": dates[0] if dates else None, "last_game_date": dates[-1] if dates else None,
            "outcomes": dict(outcomes),
            "qualified_rows": len(qualified),
            "qualified_rows_with_final": sum(str((r.get("outcome") or {}).get("status")) in ("win", "loss", "push") for r in qualified),
            "qualified_games": len({str(r.get("gameId")) for r in qualified}),
        })
    return {"source_files": list(files), "groups": out}


def main():
    store = PrivateStore(os.environ.get("SUPABASE_URL", ""), os.environ.get("SUPABASE_SERVICE_ROLE_KEY", ""))
    now = dt.datetime.now(UTC)
    result = {
        "status": "READ_ONLY_CALIBRATION_CAPACITY_AUDIT", "generated_at": now.isoformat(),
        "rule": {"train_games": 30, "test_games": 10, "train_picks": 200, "test_picks": 100,
                 "test_games_rule": "max(10, ceil(20% of graded games))",
                 "per_bin_min_train_games": 10},
        "forward": forward_audit(store, now),
        "game_forward": game_forward_audit(store, now),
        "historical_game_references": historical_reference_audit(store),
        "boards": board_audit(store),
        "history_events": history_audit(store),
        "local_frozen": local_frozen_audit(),
    }
    text = json.dumps(result, default=str, allow_nan=False, separators=(",", ":"))
    print("CALIBRATION_CAPACITY_AUDIT:", text)
    out = os.environ.get("AUDIT_OUT", "")
    if out:
        Path(out).write_text(json.dumps(result, default=str, allow_nan=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
