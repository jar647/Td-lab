"""Aggregate-only diagnostics of stored NBA odds coverage.

Run the adjacent read-only SQL through an authorized private DB connection.
Only feed its aggregate result array into this module. No network, quote
export, provider requests, schema changes, promotion or settlement approval.
Archived synchronized contracts are counts at capture time, not live plays.
"""
import argparse
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sys
from scripts.v2_nba_prop_markets import SUPPORTED_PROP_MARKETS, CORE_PROP_MARKETS

SQL_PATH = Path(__file__).with_suffix(".sql")
COUNTS = ("cached_main_sides", "cached_named_pairs", "archived_target_contracts",
          "archived_synchronized_contracts", "archived_ambiguous_contracts")
FIELDS = {"market", "board_fetched_at", *COUNTS}
MAX_INPUT = 65536


def manifest_time(value):
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("Invalid aggregate timestamp")
    t = datetime.fromisoformat(value)
    if t.utcoffset() is None:
        raise ValueError("Invalid aggregate timestamp")
    return t.astimezone(timezone.utc)


def summarize(rows, *, now):
    if not isinstance(now, datetime) or now.utcoffset() is None:
        raise ValueError("Invalid audit time")
    if not isinstance(rows, list) or len(rows) != len(SUPPORTED_PROP_MARKETS):
        raise ValueError("Incomplete market coverage")
    by_market = {}
    times = set()
    for r in rows:
        if not isinstance(r, dict) or set(r) != FIELDS:
            raise ValueError("Only aggregate coverage rows accepted")
        market = r["market"]
        if not isinstance(market, str) or market not in SUPPORTED_PROP_MARKETS or market in by_market:
            raise ValueError("Missing or ambiguous market")
        if any(type(r[k]) is not int or r[k] < 0 for k in COUNTS):
            raise ValueError("Invalid coverage counts")
        if (r["cached_named_pairs"] * 2 > r["cached_main_sides"] or
                r["archived_synchronized_contracts"] + r["archived_ambiguous_contracts"] >
                r["archived_target_contracts"]):
            raise ValueError("Inconsistent coverage counts")
        t = manifest_time(r["board_fetched_at"])
        if t is None and (r["cached_main_sides"] or r["cached_named_pairs"]):
            raise ValueError("Missing complete manifest")
        if t is not None and t > now:
            raise ValueError("Future manifest")
        times.add(t)
        counts = {k: r[k] for k in COUNTS}
        if counts["archived_synchronized_contracts"]:
            state = "ARCHIVED_SYNCHRONIZED_COVERAGE"
        elif counts["archived_target_contracts"]:
            state = "ARCHIVED_PEER_WINDOW_HELD"
        elif counts["cached_named_pairs"]:
            state = "TARGET_ONLY_NO_CROSSBOOK_ARCHIVE"
        else:
            state = "NO_CONFIRMED_ARCHIVE_COVERAGE"
        by_market[market] = {**counts, "coverage": state, "promotion": False}
    if len(times) != 1:
        raise ValueError("Inconsistent manifest timestamps")
    t = next(iter(times))
    board_status = ("NO_COMPLETE_MANIFEST" if t is None else
                    "STALE_MANIFEST" if now-t > timedelta(minutes=5) else
                    "RECENT_MANIFEST_QUOTES_NOT_VERIFIED")
    expanded = [m for m in SUPPORTED_PROP_MARKETS if m not in CORE_PROP_MARKETS]
    return {
        "status": "RESEARCH_COVERAGE_ONLY",
        "board_fetched_at": t.isoformat() if t else None,
        "board_status": board_status,
        "cached_named_pairs": sum(x["cached_named_pairs"] for x in by_market.values()),
        "expanded_cached_named_pairs": sum(by_market[m]["cached_named_pairs"] for m in expanded),
        "archived_synchronized_contracts": sum(x["archived_synchronized_contracts"] for x in by_market.values()),
        "expanded_markets_with_synchronized_archive": sum(
            by_market[m]["archived_synchronized_contracts"] > 0 for m in expanded),
        "markets": {m: by_market[m] for m in SUPPORTED_PROP_MARKETS},
        "settlement_verified": False, "validated": False, "promotion": False, "plays": [],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sql", action="store_true", help="Print the aggregate-only SQL")
    args = parser.parse_args()
    if args.sql:
        print(SQL_PATH.read_text(encoding="utf-8"), end="")
        return
    try:
        raw = sys.stdin.buffer.read(MAX_INPUT + 1)
        if len(raw) > MAX_INPUT:
            raise ValueError("Input too large")
        result = summarize(json.loads(raw), now=datetime.now(timezone.utc))
        print(json.dumps(result, allow_nan=False, separators=(",", ":")))
    except (ValueError, TypeError, OverflowError, UnicodeError):
        # No payload echo, even if someone supplies raw odds by mistake.
        print(json.dumps({"status":"INVALID_AGGREGATE_INPUT","promotion":False,"plays":[]}))
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
