"""US Eastern capture slots for automatic NBA and NFL shadow forecasts.

GitHub cron is UTC. The workflow wakes hourly and this gate decides the US
Eastern slot from the game dates and start times, so daylight saving time and
late West Coast games use the Eastern game date rather than a UTC guess.
"""
import argparse
import datetime as dt
import json
from pathlib import Path
from zoneinfo import ZoneInfo

from scripts.propline_provider import stamp

EASTERN = ZoneInfo("America/New_York")
UTC = dt.timezone.utc
MINUTE = 7
# Hourly NBA slots use the existing saved board snapshots only.
NBA_SLOT_HOURS = tuple(range(8, 22))
# A late catch-up slot covers West Coast games when an earlier hourly run was missed.
NBA_CATCHUP_HOURS = (22,)
# Day-before and game-day slots cover more of the NFL pregame window.
NFL_PREGAME_HOURS = (10, 12, 16, 18)
NFL_GAMEDAY_HOURS = tuple(range(8, 22))
SLOT_MINUTE = 7


def eastern_time(value):
    if value is None:
        value = dt.datetime.now(UTC)
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.astimezone(EASTERN)


def nfl_game_dates(path="data/game_picks.json"):
    """Return Eastern calendar dates for NFL kickoffs, never UTC date guesses."""
    data = json.loads(Path(path).read_text())
    dates = set()
    for game in data.get("games", []):
        kickoff = stamp(game.get("kickoff_at"))
        if kickoff:
            dates.add(kickoff.astimezone(EASTERN).date())
    return dates


def slot_sports(now=None, game_dates=None):
    """Return the sports due at this US Eastern slot and a diagnostic label."""
    east = eastern_time(now)
    if game_dates is None:
        game_dates = nfl_game_dates()
    today = east.date()
    tomorrow = today + dt.timedelta(days=1)
    sports = []
    reasons = []
    if east.hour in NBA_SLOT_HOURS:
        sports.append("NBA")
        reasons.append("nba_daily_slot")
    elif east.hour in NBA_CATCHUP_HOURS:
        sports.append("NBA")
        reasons.append("nba_catchup_slot")
    if today in game_dates and east.hour in NFL_GAMEDAY_HOURS:
        sports.append("NFL")
        reasons.append("nfl_eastern_game_day")
    elif tomorrow in game_dates and east.hour in NFL_PREGAME_HOURS:
        sports.append("NFL")
        reasons.append("nfl_day_before_game")
    return sports, {
        "eastern_date": today.isoformat(),
        "eastern_time": east.strftime("%H:%M ET"),
        "eastern_iso": east.isoformat(),
        "hour": east.hour,
        "slot_minute": SLOT_MINUTE,
        "reasons": reasons,
    }


def next_slots(now=None, game_dates=None, days=14, limit=8):
    """List upcoming active workflow fire times in US Eastern time."""
    if game_dates is None:
        game_dates = nfl_game_dates()
    current = eastern_time(now)
    start = current.replace(minute=MINUTE, second=0, microsecond=0)
    if start <= current:
        start += dt.timedelta(hours=1)
    upcoming = []
    for offset in range(24 * days):
        candidate = start + dt.timedelta(hours=offset)
        sports, detail = slot_sports(candidate, game_dates)
        if not sports:
            continue
        upcoming.append({
            "at": candidate.isoformat(),
            "sports": sports,
            "reasons": detail["reasons"],
        })
        if len(upcoming) >= limit:
            break
    return upcoming


def gate(event_name="schedule", now=None, game_dates=None):
    if event_name != "schedule":
        east = eastern_time(now)
        return {
            "run": True,
            "sports": "NBA,NFL",
            "slot": "manual",
            "catchup": True,
            "eastern_date": east.date().isoformat(),
            "eastern_time": east.strftime("%H:%M ET"),
            "reasons": ["manual_dispatch"],
        }
    sports, detail = slot_sports(now, game_dates)
    return {
        "run": bool(sports),
        "sports": ",".join(sports),
        "slot": "+".join(sports) if sports else "none",
        "catchup": bool(sports) and "nba_catchup_slot" in detail["reasons"],
        **detail,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description="US Eastern shadow capture schedule gate")
    parser.add_argument("--event-name", default="schedule")
    parser.add_argument("--now", default="")
    parser.add_argument("--github-output", default="")
    parser.add_argument("--show-upcoming", action="store_true")
    args = parser.parse_args(argv)
    now = dt.datetime.fromisoformat(args.now) if args.now else None
    if args.show_upcoming:
        print(json.dumps({"upcoming": next_slots(now)}, separators=(",", ":")))
        return 0
    result = gate(args.event_name, now)
    if args.github_output:
        with open(args.github_output, "a", encoding="utf-8") as out:
            out.write("run=%s\n" % ("true" if result["run"] else "false"))
            out.write("sports=%s\n" % result["sports"])
            out.write("slot=%s\n" % result["slot"])
            out.write("catchup=%s\n" % ("true" if result.get("catchup") else "false"))
    print("SHADOW_CAPTURE_SCHEDULE:", json.dumps(result, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
