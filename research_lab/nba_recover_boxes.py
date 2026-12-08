"""Targeted source recovery; never replace a box unless both sides reconcile."""
import concurrent.futures
import hashlib
import json
import time
from pathlib import Path
from urllib.request import Request,urlopen
import pandas as pd
from research_lab.nba_box_integrity import parse_minutes

URL="https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event={}"
COUNTS={"OREB":"offensive_rebounds","DREB":"defensive_rebounds","REB":"rebounds","AST":"assists","STL":"steals","BLK":"blocks","TO":"turnovers","PTS":"points","PF":"fouls"}
PAIRS={"FG":("field_goals_made","field_goals_attempted"),"3PT":("three_point_field_goals_made","three_point_field_goals_attempted"),"FT":("free_throws_made","free_throws_attempted")}
def count(x):
    n=float(x)
    if n<0 or n%1:raise ValueError("Invalid count")
    return int(n)
def recover(g):
    for attempt in range(3):
        try:
            with urlopen(Request(URL.format(g.game_id),headers={"User-Agent":"Mozilla/5.0","Accept":"application/json"}),timeout=15) as response:raw=response.read()
            break
        except Exception:
            if attempt==2:raise
            time.sleep(1+attempt)
    doc=json.loads(raw)
    competition=doc["header"]["competitions"][0]
    if str(competition["id"])!=str(g.game_id) or not competition["status"]["type"]["completed"]:raise ValueError("Game ID/status mismatch")
    expected={int(g.home_team):int(g.home_score),int(g.away_team):int(g.away_score)}
    observed={int(t["id"]):int(t["score"]) for t in competition["competitors"]}
    if observed!=expected:raise ValueError("Official score mismatch")
    rows=[];ot=[]
    for box in doc["boxscore"]["players"]:
        team=int(box["team"]["id"])
        if team not in expected:raise ValueError("Unexpected team")
        side=[]
        for group in box["statistics"]:
            labels=group.get("labels",[])
            for a in group.get("athletes",[]):
                if a.get("didNotPlay") is True:continue # Preserve unknown/absent rows in original provenance, not active recovery.
                vals=a.get("stats",[])
                if len(vals)!=len(labels):raise ValueError("Incomplete player stat row")
                stats=dict(zip(labels,vals))
                m=parse_minutes(stats["MIN"])
                if not pd.notna(m) or not 0<=m<=75:raise ValueError("Invalid player minutes")
                row={"game_id":int(g.game_id),"season":int(g.season),"season_type":2,"team_id":team,"athlete_id":int(a["athlete"]["id"]),"athlete_display_name":a["athlete"]["displayName"],"minutes":m,"starter":bool(a.get("starter",False)),"did_not_play":False}
                for label,col in COUNTS.items():row[col]=count(stats[label])
                for label,(made,attempted) in PAIRS.items():
                    x,y=map(count,stats[label].split("-"))
                    if x>y:raise ValueError("Invalid shooting")
                    row[made]=x;row[attempted]=y
                if row["points"]!=2*row["field_goals_made"]+row["three_point_field_goals_made"]+row["free_throws_made"] or row["rebounds"]!=row["offensive_rebounds"]+row["defensive_rebounds"]:raise ValueError("Player arithmetic mismatch")
                side.append(row)
        if len(side)<5 or len({x["athlete_id"] for x in side})!=len(side):raise ValueError("Invalid player coverage")
        if sum(x["points"] for x in side)!=expected[team]:raise ValueError("Player scores do not reconcile")
        mins=sum(x["minutes"] for x in side)
        periods=round((mins-240)/25)
        if not 0<=periods<=6 or abs(mins-240-25*periods)>.51*sum(x["minutes"]%1==0 for x in side)+1:raise ValueError("Minutes do not reconcile")
        ot.append(periods);rows.extend(side)
    if len(ot)!=2 or ot[0]!=ot[1] or set(x["team_id"] for x in rows)!=set(expected):raise ValueError("Both teams must reconcile")
    return rows,hashlib.sha256(raw).hexdigest()
def main():
    root=Path("research_lab/local")
    a=pd.read_parquet(root/"nba_box_integrity.parquet")
    g=pd.read_parquet(root/"nba_games.parquet")
    p=pd.read_parquet(root/"nba_player_box_archive.parquet")
    targets=g[g.game_id.isin(a.loc[(~a.accepted)&(a.season==2019),"game_id"])]
    manifest=[];replacement=[]
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        futures={pool.submit(recover,r):r for r in targets.itertuples(index=False)}
        for future in concurrent.futures.as_completed(futures):
            r=futures[future]
            try:
                rows,digest=future.result()
                replacement.extend(rows)
                manifest.append({"game_id":int(r.game_id),"status":"recovered","rows":len(rows),"sha256":digest,"url":URL.format(r.game_id)})
            except Exception as e:manifest.append({"game_id":int(r.game_id),"status":"quarantined","reason":str(e)})
    fixed={r["game_id"] for r in replacement}
    if replacement:
        p.to_parquet(root/"nba_player_box_archive_original.parquet",index=False)
        p=pd.concat([p[~p.game_id.isin(fixed)],pd.DataFrame(replacement)],ignore_index=True)
        p.to_parquet(root/"nba_player_box_archive.parquet",index=False)
    report={"targeted":len(targets),"recovered":len(fixed),"records":manifest,"limitations":["Direct ESPN summary is a refreshed version of same provider, not independent historical corroboration","Only active rows recovered; unknown participation not imputed","Full archive integrity gate reruns after recovery"]}
    (root/"nba_recovery_manifest.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__":main()
