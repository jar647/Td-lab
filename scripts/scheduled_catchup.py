"""Catch-up checks for missed scheduled capture runs.

Read-only against the store except for the normal idempotent capture paths.
It reports when a late run fills missing work and when the pregame window for
started games has already passed.
"""
import argparse
import collections
import datetime as dt
import json
import os
from pathlib import Path
from zoneinfo import ZoneInfo

from scripts.propline_forward_entries import TABLE, read_pages
from scripts.propline_forward_grades import catchup_grades
from scripts.propline_provider import stamp
from scripts.propline_store import PrivateStore, UTC
from scripts.shadow_capture_schedule import NBA_CATCHUP_HOURS, NBA_SLOT_HOURS

ROOT = Path(__file__).resolve().parents[1]
EASTERN = ZoneInfo("America/New_York")
SHADOW = "shadow-mainline-nba-v1"


def _shadow_entries(store):
    return [e for e in read_pages(store, TABLE, {
        "select": "entry_key,sport,model_version,game_id,tipoff,recorded_at,forecast_at",
        "sport": "eq.NBA", "model_version": "eq." + SHADOW,
        "order": "entry_key.asc"}, limit=500)
        if e.get("sport") == "NBA" and e.get("model_version") == SHADOW]


def _nba_games(path=None):
    data = json.loads(Path(path or (ROOT / "data/nba_games.json")).read_text())
    return {str(g["id"]): g for g in data.get("games", []) if g.get("id")}


def summarize_shadow(entries, games, now):
    now = stamp(now)
    today = now.astimezone(EASTERN).date()
    cutoff = now - dt.timedelta(hours=48)
    recent = [e for e in entries if stamp(e.get("tipoff")) and cutoff <= stamp(e["tipoff"]) <= now]
    entry_games = {str(e.get("game_id")) for e in entries if str(e.get("game_id")) in games}
    started = []
    for gid, game in games.items():
        tip = stamp(game.get("date"))
        if tip and cutoff <= tip <= now and game.get("status") in ("STATUS_FINAL", "STATUS_IN_PROGRESS", "STATUS_END_PERIOD", "STATUS_HALFTIME"):
            started.append(gid)
    started_with = [gid for gid in started if gid in entry_games]
    started_without = [gid for gid in started if gid not in entry_games]
    today_started_without = [gid for gid in started_without
                             if stamp(games[gid].get("date")).astimezone(EASTERN).date() == today]
    expected_hours = [h for h in (*NBA_SLOT_HOURS, *NBA_CATCHUP_HOURS)
                      if h < now.astimezone(EASTERN).hour or
                      (h == now.astimezone(EASTERN).hour and now.astimezone(EASTERN).minute >= 7)]
    today_hours = {stamp(e.get("recorded_at")).astimezone(EASTERN).hour for e in entries
                   if stamp(e.get("recorded_at")) and stamp(e["recorded_at"]).astimezone(EASTERN).date() == today}
    return {
        "window_hours": 48,
        "shadow_entries_last_48h": len(recent),
        "started_games_last_48h": len(started),
        "started_games_with_shadow": len(started_with),
        "started_games_without_shadow": len(started_without),
        "today_started_without_shadow": len(today_started_without),
        "today_expected_slots": expected_hours,
        "today_slots_with_recorded_entry": sorted(h for h in expected_hours if h in today_hours),
        "today_slots_without_recorded_entry": sorted(h for h in expected_hours if h not in today_hours),
    }


def snapshot_shadow(store, now):
    entries = _shadow_entries(store)
    games = _nba_games()
    return {"captured_at": stamp(now).isoformat(),
            "entry_keys": sorted(e["entry_key"] for e in entries),
            "summary": summarize_shadow(entries, games, now)}


def compare_shadow(before, store, now, event_name="schedule", catchup=False):
    entries = _shadow_entries(store)
    after = summarize_shadow(entries, _nba_games(), now)
    before_keys = set((before or {}).get("entry_keys") or [])
    new_keys = sorted({e["entry_key"] for e in entries} - before_keys)
    new_games = {str(e.get("game_id")) for e in entries if e["entry_key"] in new_keys}
    manual = event_name not in ("schedule", "push", "pull_request")
    is_catchup = bool(catchup or manual or (str(catchup).lower() == "true"))
    lines = ["SHADOW_CATCHUP_CHECK: " + json.dumps(after, separators=(",", ":"))]
    if new_keys and is_catchup:
        lines.append("SHADOW_CATCHUP_FILLED: recorded %d new shadow entries for %d NBA games in this catch-up run." % (len(new_keys), len(new_games)))
    elif is_catchup:
        lines.append("SHADOW_CATCHUP_EMPTY: catch-up ran; no new shadow entries were available before tipoff.")
    if after["started_games_without_shadow"]:
        lines.append("SHADOW_SLOT_UNRECOVERABLE: %d started NBA game(s) in the last 48h have no shadow entry; their pregame window has passed." % after["started_games_without_shadow"])
    return {"summary": after, "new_entries": len(new_keys), "new_games": len(new_games),
            "catchup": is_catchup, "lines": lines}


def main(argv=None):
    parser = argparse.ArgumentParser(description="Catch-up checks for missed scheduled work")
    parser.add_argument("--shadow-before", default="", help="Write a shadow pre-run snapshot")
    parser.add_argument("--shadow-after", action="store_true", help="Compare live shadow entries with --before")
    parser.add_argument("--before", default="", help="Pre-run shadow snapshot JSON path")
    parser.add_argument("--event", default="schedule")
    parser.add_argument("--catchup", default="false")
    parser.add_argument("--grade-catchup", action="store_true", help="Fill missing forward grades from stored history")
    parser.add_argument("--now", default="")
    args = parser.parse_args(argv)
    store = PrivateStore(
        os.environ.get("SUPABASE_URL", "https://sztsnosjypcokgwpquxx.supabase.co"),
        os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "") or os.environ.get("GAME_CAPTURE_SERVICE_ROLE_KEY", ""),
    )
    now = stamp(args.now) if args.now else dt.datetime.now(UTC)
    if args.shadow_before:
        Path(args.shadow_before).write_text(json.dumps(snapshot_shadow(store, now), separators=(",", ":")) + "\n")
        print("SHADOW_CATCHUP_BASELINE:", args.shadow_before)
        return 0
    if args.shadow_after:
        before = {}
        if args.before and Path(args.before).exists():
            before = json.loads(Path(args.before).read_text())
        result = compare_shadow(before, store, now, args.event, args.catchup)
        for line in result["lines"]:
            print(line)
        if not result["catchup"] and result["new_entries"]:
            print("SHADOW_CATCHUP_CHECK: normal scheduled run recorded %d new shadow entries." % result["new_entries"])
        return 0
    if args.grade_catchup:
        result = catchup_grades(store, now=now)
        print("FORWARD_GRADE_CATCHUP:", json.dumps(result, separators=(",", ":")))
        if result["recent_grades_recovered"] or result["new_grades"]:
            print("FORWARD_GRADE_CATCHUP_FILLED: recovered %d missing grades (%d from the last 48h)." % (result["new_grades"], result["recent_grades_recovered"]))
        if result["recent_pending_after"]:
            print("FORWARD_GRADE_CATCHUP_UNRECOVERABLE: %d recent entry(ies) still ungraded after catch-up (missing or ambiguous history, or history not captured yet)." % result["recent_pending_after"])
        return 0
    parser.error("choose --shadow-before, --shadow-after, or --grade-catchup")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
