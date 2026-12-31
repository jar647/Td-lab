"""Single request using the existing free NBA injury collector. Fail closed."""
import datetime as dt
import hashlib
import json
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from nba_injuries import ESPN, fetch, espn

def refresh(diagnosis, destination):
    tip = dt.datetime.fromisoformat(diagnosis["starts_at"].replace("Z", "+00:00"))
    now = dt.datetime.now(dt.timezone.utc)
    if diagnosis["status"] not in ("STALE_NEAR_TIP_HOLD_VERIFIED", "STALE_NEAR_TIP_REFRESH_REQUIRED") or not now + dt.timedelta(minutes=20) < tip <= now + dt.timedelta(minutes=90):
        raise ValueError("Outside safe pregame recovery window; no request")
    body = fetch(ESPN)
    retrieved = dt.datetime.now(dt.timezone.utc)
    data = json.loads(body)
    rows = espn(data)
    if len(rows) < 5 or any(not isinstance(r.get("player"), str) or not r["player"].strip() or not isinstance(r.get("status"), str) or not r["status"].strip() for r in rows):
        raise ValueError("Availability response is incomplete")
    payload = {"generated_at": retrieved.isoformat(), "source": "ESPN", "status": "ok",
               "response_sha256": hashlib.sha256(body.encode()).hexdigest(), "injuries": rows}
    with open(destination, "x") as file:
        json.dump(payload, file)
    print("NBA_AVAILABILITY_REFRESH", json.dumps({"status":"OK","source":"ESPN","records":len(rows),"retrieved_at":retrieved.isoformat(),"availability_requests":1,"odds_requests":0,"db_requests":0}))

if __name__ == "__main__":
    try:
        refresh(json.loads(pathlib.Path(sys.argv[1]).read_text()), sys.argv[2])
    except Exception as exc:
        print("NBA_AVAILABILITY_REFRESH_HELD", type(exc).__name__)
        sys.exit(1)
