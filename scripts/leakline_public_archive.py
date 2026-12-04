"""Optional public archive probe. Never substitutes current injury/position evidence with future snapshots."""
import datetime as dt
import io
import json
import pathlib
import urllib.request
import urllib.error
import pyarrow.parquet as pq

BASE = "https://basketball-data.billmill.org/nba/"
NOW = dt.datetime.now(dt.timezone.utc)
YEAR = NOW.year + int(NOW.month >= 10)
OUT = pathlib.Path("leakline-ingest/public-archive.json")
POSITIONS = {"PG", "SG", "SF", "PF", "C"}
STATUSES = {"Out", "Doubtful", "Questionable", "Probable", "Available"}

def fetch(path):
    url = BASE + path
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "LeakLine NBA data validation/1.0"}), timeout=20) as response:
            if response.status != 200:
                raise ValueError(f"{url} HTTP {response.status}: {response.read(300)!r}")
            data = response.read(30_000_001)
    except urllib.error.HTTPError as exc:
        raise ValueError(f"{url} HTTP {exc.code}: {exc.read(300)!r}") from exc
    if len(data) > 30_000_000:
        raise ValueError(f"{url} exceeds probe size limit")
    return url, data

def read_table(path, columns):
    url, raw = fetch(path)
    table = pq.read_table(io.BytesIO(raw), columns=columns)
    return url, table.to_pylist()

def iso(value):
    return value.isoformat() if hasattr(value, "isoformat") else str(value)

def main():
    report = {"asOf": NOW.isoformat(), "season": f"{YEAR-1}-{str(YEAR)[-2:]}", "positions": [], "injuries": [], "rosters": [], "rosterPositions": [], "failures": [], "recommendationReady": False}
    try:
        url, rows = read_table(f"dunksandthrees/epm_daily/season={YEAR}/data.parquet", ["season","as_of_date","season_type","player_id","team_id","position"])
        seen = set()
        for r in rows:
            if r["season"] != YEAR or r["season_type"] != "regular_season" or r["position"] not in POSITIONS:
                continue
            date = dt.date.fromisoformat(iso(r["as_of_date"]))
            if date > NOW.date() or not r["player_id"] or not r["team_id"]:
                continue
            key = (str(r["player_id"]), str(r["team_id"]), date)
            if key in seen:
                raise ValueError("Duplicate daily position row")
            seen.add(key)
            report["positions"].append({"playerId":key[0],"teamId":key[1],"date":date.isoformat(),"position":r["position"],"source":url,"method":"Archived listed primary position proxy, not observed matchup"})
        if not report["positions"]:
            raise ValueError("No usable five-position rows")
        print("Archive position rows:", len(report["positions"]))
    except Exception as exc:
        report["positions"] = []
        report["failures"].append({"feed":"positions","error":str(exc)})
        print("Position archive unavailable:", exc)
    try:
        url, rows = read_table(f"stats/injury_report/season={YEAR}/data.parquet", ["season","game_id","team_id","player_id","report_time","game_date","status","reason","detail"])
        seen = set()
        for r in rows:
            t = r["report_time"]
            if r["season"] != YEAR or not isinstance(t, dt.datetime) or t.tzinfo is None or t > NOW or r["status"] not in STATUSES or not all(r[k] for k in ("game_id","team_id","player_id")):
                continue
            key = (str(r["game_id"]),str(r["player_id"]),t)
            if key in seen:
                raise ValueError("Duplicate archived report row")
            seen.add(key)
            report["injuries"].append({"gameId":key[0],"playerId":key[1],"teamId":str(r["team_id"]),"reportAt":t.isoformat(),"gameDate":iso(r["game_date"]),"status":r["status"].upper(),"reason":r["reason"],"detail":r["detail"],"source":url,"archivedOfficialReport":True})
        if not report["injuries"]:
            raise ValueError("No usable archived injury reports")
        print("Archive injury rows:",len(report["injuries"]), "latest report:",max(r["reportAt"] for r in report["injuries"]))
    except Exception as exc:
        report["injuries"] = []
        report["failures"].append({"feed":"injuries","error":str(exc)})
        print("Injury archive unavailable:",exc)
    try:
        roster_url, roster_rows = read_table(f"stats/rosters_daily/season={YEAR}/data.parquet", ["season","as_of_date","team_id","player_id","position","two_way"])
        name_url, name_rows = read_table(f"stats/player_seasons/season={YEAR}/data.parquet", ["season","player_id","name"])
        names = {str(r["player_id"]): r["name"] for r in name_rows if r["season"] == YEAR and r["player_id"] and r["name"]}
        today = NOW.astimezone(__import__("zoneinfo").ZoneInfo("America/New_York")).date()
        eligible = [r for r in roster_rows if r["season"] == YEAR and r["team_id"] and dt.date.fromisoformat(iso(r["as_of_date"])) <= today]
        pos_seen = set()
        for r in eligible:
            if not r["player_id"] or r["position"] not in POSITIONS:
                continue
            key = (str(r["player_id"]), str(r["team_id"]), iso(r["as_of_date"]))
            if key in pos_seen:
                raise ValueError("Duplicate daily roster position row")
            pos_seen.add(key)
            report["rosterPositions"].append({"playerId":key[0],"teamId":key[1],"date":key[2],"position":r["position"],"source":roster_url,"method":"Archived roster listed position"})
        print("Exact five-position daily roster records:", len(report["rosterPositions"]))
        dates = sorted({iso(r["as_of_date"]) for r in eligible},reverse=True)
        if not dates:
            raise ValueError("No roster snapshot")
        latest = dates[0]
        groups = {}
        for r in eligible:
            if iso(r["as_of_date"]) != latest:
                continue
            team_id, player_id = str(r["team_id"]), str(r["player_id"])
            if not r["player_id"] or player_id not in names:
                raise ValueError("Roster identity missing")
            groups.setdefault(team_id,[]).append({"playerId":player_id,"name":names[player_id],"position":r["position"],"twoWay":r["two_way"]})
        if len(groups) != 30 or any(not 13 <= len(ps) <= 21 or len({p["playerId"] for p in ps}) != len(ps) for ps in groups.values()):
            raise ValueError("Incomplete or duplicate roster snapshot")
        all_ids = [p["playerId"] for ps in groups.values() for p in ps]
        if len(set(all_ids)) != len(all_ids):
            raise ValueError("Player assigned to multiple teams")
        report["rosters"] = [{"teamId":team,"date":latest,"players":ps,"source":roster_url,"nameSource":name_url} for team,ps in groups.items()]
        print("Archived daily roster:",latest,"teams:",len(groups),"players:",len(all_ids))
    except Exception as exc:
        report["rosters"] = []
        report["rosterFailure"] = str(exc)
        print("Daily roster archive unavailable:",exc)
    OUT.parent.mkdir(parents=True,exist_ok=True)
    OUT.write_text(json.dumps(report,separators=(",",":")))
    if report["failures"]:
        raise SystemExit("Archive coverage incomplete; see artifact. No recommendations enabled.")

if __name__ == "__main__":
    main()
