"""Explicit date-bound V2 capture requests; never schedule or promote a model."""
import datetime as dt
import json
import os
import re
import sys
from zoneinfo import ZoneInfo

NY = ZoneInfo("America/New_York")


def requested_day(value, now):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise ValueError("Expected YYYY-MM-DD basketball date")
    if dt.date.fromisoformat(value) != now.astimezone(NY).date():
        raise ValueError("Capture request does not match current New York date")
    return value


def request(payload, now):
    if not isinstance(payload, dict) or set(payload) != {"basketball_date", "attempt"}:
        raise ValueError("Invalid capture request schema")
    value, attempt = payload["basketball_date"], payload["attempt"]
    if type(attempt) is not int:
        raise ValueError("Invalid attempt")
    if value is None and attempt == 0:
        return None
    if attempt < 1:
        raise ValueError("Invalid attempt")
    return requested_day(value, now)


if __name__ == "__main__":
    mode, arg = sys.argv[1:]
    now = dt.datetime.now(dt.timezone.utc)
    if mode == "dispatch":
        value = requested_day(arg, now)
    elif mode == "file":
        with open(arg, encoding="utf-8") as f:
            value = request(json.load(f), now)
    else:
        raise ValueError("Unsupported request mode")
    if value is not None:
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
            f.write(f"basketball_date={value}\n")
        print("NBA_CAPTURE_REQUEST", value)
    else:
        print("NBA_CAPTURE_REQUEST NONE")
