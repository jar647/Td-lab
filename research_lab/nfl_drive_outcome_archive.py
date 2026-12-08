"""Explicit drive scoring events, reconciled to official game totals."""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.nfl_drive_scoring_audit import norm
from research_lab.nfl_epa_replay import URL

OUTCOMES=(0,3,6,7,8)
def reconstruct(g,home,away,expected):
    teams=(home,away)
    drives={t:{} for t in teams};non={t:0 for t in teams}
    last=None
    def eq(a,b):return pd.notna(a) and a==b
    for x in g.sort_values("play_id").itertuples(index=False):
        t=norm(x.posteam);d=norm(x.defteam);k=x.fixed_drive
        if x.play_type=="no_play":continue
        valid=t in drives and pd.notna(k)
        if valid and (x.play_type in ("run","pass") or eq(x.field_goal_result,"made")):
            drives[t].setdefault(k,0)
        if eq(x.touchdown,1):
            s=norm(x.td_team)
            if s not in drives:raise ValueError("Unidentified touchdown team")
            if s==t and valid and x.play_type in ("run","pass"):
                drives[t][k]+=6;last=(s,k)
            else:
                non[s]+=6;last=(s,None)
        elif eq(x.field_goal_result,"made"):
            if not valid:raise ValueError("Field goal without drive")
            drives[t][k]+=3
        elif eq(x.extra_point_result,"good") or eq(x.two_point_conv_result,"success"):
            if not last or last[0]!=t:raise ValueError("Unmatched conversion")
            pts=1 if eq(x.extra_point_result,"good") else 2
            if last[1] is None:non[t]+=pts
            else:drives[t][last[1]]+=pts
            last=None
        elif eq(x.defensive_two_point_conv,1):
            if d not in non:raise ValueError("Unidentified defensive conversion")
            non[d]+=2;last=None
        elif eq(x.safety,1):
            if d not in non:raise ValueError("Unidentified safety")
            non[d]+=2
    result={}
    for t in teams:
        vals=list(drives[t].values())
        if not 3<=len(vals)<=30 or any(v not in OUTCOMES for v in vals):raise ValueError("Unsupported drive distribution")
        if sum(vals)+non[t]!=expected[t]:raise ValueError("Official score mismatch")
        result[t]={"drives":len(vals),"nonoffensive_points":non[t],**{"n"+str(v):vals.count(v) for v in OUTCOMES}}
    return result

def regulation(g,home,away,expected):
    """Use the last regulation scoreboard when audited play-by-play has overtime."""
    if g.qtr.isna().all():raise ValueError("Quarter unavailable")
    if not g.qtr.gt(4).any():return reconstruct(g,home,away,expected)
    plays=g[g.qtr.le(4)]
    scoreboard=plays.sort_values("play_id")[["total_home_score","total_away_score"]].dropna()
    if scoreboard.empty:raise ValueError("Missing regulation scoreboard")
    h,a=scoreboard.iloc[-1]
    if h!=a or h>expected[home] or a>expected[away]:
        raise ValueError("Invalid regulation overtime boundary")
    return reconstruct(plays,home,away,{home:int(h),away:int(a)})

def main():
    root=Path("research_lab/local")
    games=pd.read_parquet(root/"nfl_games.parquet")
    rows=[];failures=[]
    cols=["game_id","play_id","posteam","defteam","play_type","fixed_drive","touchdown","td_team","field_goal_result","extra_point_result","two_point_conv_result","safety","defensive_two_point_conv","qtr","total_home_score","total_away_score"]
    for season in sorted(games.season.unique()):
        p=pd.read_parquet(URL.format(season),columns=cols)
        schedule=games[games.season==season].set_index("game_id")
        for gid,g in p.groupby("game_id",sort=False):
            if gid not in schedule.index:continue
            r=schedule.loc[gid];h,a=norm(r.home_team),norm(r.away_team)
            try:
                if g.play_id.duplicated().any():raise ValueError("Duplicate play")
                z=reconstruct(g,h,a,{h:r.home_score,a:r.away_score})
                reg=regulation(g,h,a,{h:r.home_score,a:r.away_score})
                for t,o,side in ((h,a,"home"),(a,h,"away")):
                    rows.append({"game_id":gid,"season":int(season),"week":int(gid.split("_")[1]),"gameday":str(r.gameday),"team":t,"opp":o,"side":side,**z[t],**{"reg_"+k:v for k,v in reg[t].items()}})
            except Exception as e:failures.append({"game_id":gid,"season":int(season),"reason":str(e)})
    f=pd.DataFrame(rows)
    if f.empty or f.duplicated(["game_id","team"]).any() or not f.groupby("game_id").size().eq(2).all():raise ValueError("Invalid paired archive")
    if not f[["n"+str(v) for v in OUTCOMES]].sum(axis=1).eq(f.drives).all():raise ValueError("Drive count conservation")
    if not f[["reg_n"+str(v) for v in OUTCOMES]].sum(axis=1).eq(f.reg_drives).all():raise ValueError("Regulation drive count conservation")
    coverage=len(f)/(2*len(games))
    by={str(s):int((f.season==s).sum())/(2*int((games.season==s).sum())) for s in sorted(games.season.unique())}
    report={"games":len(f)//2,"coverage":coverage,"season_coverage":by,"failure_count":len(failures),"failures":failures[:30],"limitations":["Scrimmage drives plus scoring field-goal-only drives; does not count every possession","Final-game and regulation drive outcomes are recorded separately","Nonoffensive scoring retained as separate game-level component","Explicit scoring only; no imputation"]}
    f.to_parquet(root/"nfl_drive_outcomes.parquet",index=False)
    (root/"nfl_drive_outcomes.json").write_text(json.dumps(report,indent=2));print(json.dumps(report,indent=2))
    if coverage<.98 or min(by.values())<.95:raise ValueError("Drive outcome archive quality gate")
if __name__=="__main__":main()
