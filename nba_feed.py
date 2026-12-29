#!/usr/bin/env python3
"""NBA data feed: ESPN public scoreboard and summary. No API keys required."""
import json,urllib.request,datetime,pathlib,time,sys
from nba_first_basket import extract_first_baskets
from nba_shot_profile import extract_shot_profile
from nba_rotation_profile import extract_rotation_profile
ROOT=pathlib.Path(__file__).resolve().parent
OUT=ROOT/"data"/"nba_games.json"
def get(url):
 req=urllib.request.Request(url,headers={"User-Agent":"Mozilla/5.0 (compatible; PropVault/1.0)","Accept":"application/json"})
 with urllib.request.urlopen(req,timeout=25) as r:return json.load(r)
today=datetime.datetime.now(datetime.timezone.utc).date()
games=[]
seen_events=set()
scoreboards_ok=0
failed_dates=[]
invalid_active=[]
reused=0
season_start_day=datetime.date(today.year-(today.month<10),10,1)
previous={}
covered_dates=set()
if OUT.exists():
 try:
  prior=json.loads(OUT.read_text())
  previous={str(g["id"]):g for g in prior.get("games",[]) if g.get("id")}
  if prior.get("season_start")==season_start_day.isoformat():covered_dates=set(prior.get("covered_scoreboard_dates",[]))
 except (OSError,ValueError,TypeError) as e:print("previous feed unavailable",str(e))
def tip_date(game):
 try:return datetime.datetime.fromisoformat(game["date"].replace("Z","+00:00")).date()
 except (KeyError,ValueError,AttributeError,TypeError):return None
def complete_final(game):
 if game.get("status")!="STATUS_FINAL":return False
 players=game.get("players") or []
 teams=(game.get("home"),game.get("away"))
 return all(team and sum(1 for p in players if p.get("team")==team and not p.get("didNotPlay") and all(k in (p.get("stats") or {}) for k in ("MIN","PTS","REB","AST")) )>=5 for team in teams)
def same_fixture(a,b):
 return all(a.get(k)==b.get(k) for k in ("id","date","home","away","season_type"))

season_offset=(season_start_day-today).days
for delta in range(season_offset,4):
 date=(today+datetime.timedelta(days=delta)).strftime("%Y%m%d")
 if delta < -35 and date in covered_dates:continue
 try: board=get("https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates="+date)
 except Exception as e: print("scoreboard",date,str(e));failed_dates.append(delta);continue
 scoreboards_ok+=1
 if delta<=-3:covered_dates.add(date)
 for event in board.get("events",[]):
  if event.get("id") in seen_events:continue
  competition=(event.get("competitions") or [{}])[0]
  teams=competition.get("competitors",[])
  status=event.get("status",{}).get("type",{}).get("name","")
  if len(teams)!=2:
   print("Skipped event without two competitors",event.get("id"),status)
   if status in ("STATUS_FINAL","STATUS_IN_PROGRESS"):invalid_active.append(str(event.get("id")))
   continue
  season_type=(event.get("season") or {}).get("type")
  game={"id":event["id"],"date":event.get("date"),"status":status,"season_type":season_type,"home":next((x["team"]["displayName"] for x in teams if x.get("homeAway")=="home"),""),"away":next((x["team"]["displayName"] for x in teams if x.get("homeAway")=="away"),""),"players":[]}
  if not game["home"] or not game["away"] or game["home"]==game["away"]:
   print("Skipped unresolved team pairing",game["id"],status,repr(game["home"]),repr(game["away"]))
   if status in ("STATUS_FINAL","STATUS_IN_PROGRESS"):invalid_active.append(str(game["id"]))
   continue
  seen_events.add(event["id"])
  old=previous.get(str(game["id"]))
  # Completed historical box scores are immutable for ordinary refreshes.
  # Refetch recent finals to capture scorer corrections and newly completed games.
  if status=="STATUS_FINAL" and delta<=-3 and old and same_fixture(old,game) and complete_final(old) and all(k in old for k in ("shot_profile","rotation_profile","first_basket")):
   games.append(old)
   reused+=1
   continue
  try:
   if status not in ("STATUS_FINAL","STATUS_IN_PROGRESS"): raise ValueError("pregame box score unavailable")
   detail=get("https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event="+event["id"])
   if status=="STATUS_FINAL" and season_type==2:
    try:game["shot_profile"]=extract_shot_profile(detail)
    except (AttributeError,TypeError,ValueError):game["shot_profile"]={"available":False,"reason":"Shot descriptions unavailable; shooting box score retained"}
    try:game["rotation_profile"]=extract_rotation_profile(detail)
    except (AttributeError,TypeError,ValueError):game["rotation_profile"]={"available":False,"reason":"Substitution history unavailable"}
    game["first_basket"]=extract_first_baskets(detail)
    game["first_basket"]["source_url"]="https://www.espn.com/nba/playbyplay/_/gameId/"+event["id"]
   for team in detail.get("boxscore",{}).get("players",[]):
    teamname=team.get("team",{}).get("displayName","")
    for group in team.get("statistics",[]):
     labels=group.get("labels",[])
     for athlete in group.get("athletes",[]):
      stats=dict(zip(labels,athlete.get("stats",[])))
      for label in ("3PT","3PT FG","3PT FG"):
       raw=stats.get(label)
       if isinstance(raw,str) and "-" in raw:
        try:stats["3PM"]=int(raw.split("-")[0])
        except ValueError:pass
      game["players"].append({"id":athlete.get("athlete",{}).get("id"),"name":athlete.get("athlete",{}).get("displayName"),"team":teamname,"position":(athlete.get("athlete",{}).get("position") or {}).get("abbreviation"),"stats":stats,"starter":athlete.get("starter",False),"didNotPlay":athlete.get("didNotPlay",False)})
  except ValueError:pass
  except Exception as e:print("summary",event["id"],str(e))
  if status=="STATUS_FINAL" and not complete_final(game) and old and same_fixture(old,game) and complete_final(old):
   print("Retained complete prior final after incomplete refresh",game["id"])
   game=old
  games.append(game)
# ESPN can intermittently omit a future date from the scoreboard. Preserve previously
# published scheduled events for the next four days rather than erase the slate.
if OUT.exists():
 try:
  now=datetime.datetime.now(datetime.timezone.utc)
  for old in previous.values():
   if old.get("id") in seen_events or old.get("status")!="STATUS_SCHEDULED":continue
   try:tip=datetime.datetime.fromisoformat(old["date"].replace("Z","+00:00"))
   except (ValueError,KeyError,AttributeError):continue
   if now<=tip<=now+datetime.timedelta(days=4):
    games.append(old)
    seen_events.add(old["id"])
    print("Preserved missing scheduled event",old["id"],old.get("away"),"@",old.get("home"))
 except (OSError,ValueError,TypeError) as e:print("previous feed fallback unavailable",str(e))
# A missing recent scoreboard cannot establish freshness. Do not replace the
# published feed when an overdue scheduled event is unresolved or a new final
# lacks a usable box score. Older complete finals survive scoreboard omissions.
window_start=season_start_day
for old in previous.values():
 day=tip_date(old)
 if str(old.get("id")) not in seen_events and day is not None and window_start<=day<=today and complete_final(old):
  games.append(old)
  seen_events.add(str(old["id"]))
now=datetime.datetime.now(datetime.timezone.utc)
current={str(g["id"]):g for g in games}
unresolved=[]
for old in previous.values():
 if old.get("status")!="STATUS_SCHEDULED":continue
 try:tip=datetime.datetime.fromisoformat(old["date"].replace("Z","+00:00"))
 except (ValueError,KeyError,AttributeError,TypeError):continue
 if tip.date()>=season_start_day and tip<=now-datetime.timedelta(hours=4):
  new=current.get(str(old["id"]))
  if not new or new.get("status") in ("STATUS_SCHEDULED","STATUS_IN_PROGRESS") or (new.get("status")=="STATUS_FINAL" and not complete_final(new)):
   unresolved.append(str(old["id"]))
incomplete=[str(g["id"]) for g in games if g.get("status")=="STATUS_FINAL" and g.get("season_type")==2 and not complete_final(g)]
print("Reused complete historical finals",reused,"recent scoreboard failures",[x for x in failed_dates if x>=-2],"unresolved overdue games",unresolved,"incomplete finals",incomplete)
if failed_dates or unresolved or incomplete or invalid_active:
 print("NBA feed incomplete: retaining last published feed instead of stamping stale or incomplete data as fresh",file=sys.stderr)
 sys.exit(1)
if scoreboards_ok==0 or not games:
 print("NBA feed failure: no valid scoreboards or games; refusing to publish empty feed",file=sys.stderr)
 sys.exit(1)
OUT.parent.mkdir(parents=True,exist_ok=True)
OUT.write_text(json.dumps({"generated_at":datetime.datetime.now(datetime.timezone.utc).isoformat(),"source":"ESPN public NBA scoreboard/summary","season_start":season_start_day.isoformat(),"covered_scoreboard_dates":sorted(covered_dates),"games":games},separators=(",",":")))
print("Wrote",len(games),"games",sum(len(g["players"]) for g in games),"player records")
# Season-to-date pregame averages from completed ESPN box scores.
# Avoid unverified athlete endpoint shapes and publish only observed stats.
season_start=datetime.datetime(today.year-(today.month<10),10,1,tzinfo=datetime.timezone.utc)
season_rows={}
for game in games:
 if game["status"]!="STATUS_FINAL" or game.get("season_type")!=2:continue
 try:game_date=datetime.datetime.fromisoformat(game["date"].replace("Z","+00:00"))
 except (ValueError,AttributeError):continue
 if game_date<season_start:continue
 for player in game["players"]:
  if player.get("didNotPlay") or not player.get("id"):continue
  stats=player.get("stats") or {}
  values={}
  for key,source in (("avgPoints","PTS"),("avgRebounds","REB"),("avgAssists","AST"),("avgMinutes","MIN")):
   raw=stats.get(source)
   try:
    if source=="MIN" and ":" in str(raw):
     mm,ss=str(raw).split(":",1)
     values[key]=float(mm)+float(ss)/60
    else:values[key]=float(raw)
   except (TypeError,ValueError):pass
  raw=stats.get("3PM",stats.get("3PT"))
  try:values["avgThreePointFieldGoalsMade"]=float(str(raw).split("-")[0])
  except (TypeError,ValueError):pass
  if len(values)<4 or values.get('avgMinutes',0)<=0:continue
  season_rows.setdefault(str(player["id"]),[]).append(values)
season_players={}
for pid,rows in season_rows.items():
 season_players[pid]={k:round(sum(r[k] for r in rows if k in r)/sum(k in r for r in rows),2) for k in rows[0] if any(k in r for r in rows)}
 season_players[pid]["games"]=len(rows)
if season_players:
 (ROOT/"data"/"nba_season_stats.json").write_text(json.dumps({"generated_at":datetime.datetime.now(datetime.timezone.utc).isoformat(),"season":season_start.year+1,"source":"ESPN final box scores; observed season-to-date sample","players":season_players},separators=(",",":")))
 print("Published observed season averages for",len(season_players),"players")
else:print("No completed season box scores; retaining existing season stats")

