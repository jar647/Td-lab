"""Research-only NFL drive scoring audit; use exact score increments and explicit scoring events."""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.nfl_epa_replay import URL

ALIASES={"OAK":"LV","SD":"LAC","STL":"LA","LAR":"LA","JAC":"JAX","WSH":"WAS"}
def norm(x):
    return ALIASES.get(x,x)
def explicit_scoring(g,h,a,expected):
    # A separate event ledger can recover games whose cumulative score
    # snapshots are stale, out of order, or revised. Never guess missing points.
    off={h:0,a:0};non={h:0,a:0};unknown={h:0,a:0}
    last_td=None
    def eq(value,want):
        return pd.notna(value) and value==want
    for x in g.itertuples(index=False):
        team=norm(x.posteam);defense=norm(x.defteam)
        if x.play_type=="no_play":continue
        if eq(x.touchdown,1):
            scorer=norm(x.td_team)
            if scorer not in off:raise ValueError("TD without scoring team")
            category="off" if team==scorer and x.play_type in ("run","pass") else "non"
            (off if category=="off" else non)[scorer]+=6
            last_td=(scorer,category)
        elif eq(x.field_goal_result,"made"):
            if team not in off:raise ValueError("FG without scoring team")
            off[team]+=3
        elif eq(x.extra_point_result,"good") or eq(x.two_point_conv_result,"success"):
            if team not in off or not last_td or last_td[0]!=team:raise ValueError("Conversion without preceding TD")
            (off if last_td[1]=="off" else non)[team]+=1 if eq(x.extra_point_result,"good") else 2
            last_td=None
        elif eq(x.defensive_two_point_conv,1):
            if defense not in non:raise ValueError("Defensive conversion without scoring team")
            non[defense]+=2
            last_td=None
        elif eq(x.safety,1):
            if defense not in non:raise ValueError("Safety without defending team")
            non[defense]+=2
    if any(off[t]+non[t]!=expected[t] for t in (h,a)):
        raise ValueError("Explicit scoring events do not reconcile to official score")
    return off,non,unknown

def main():
    root=Path("research_lab/local")
    games=pd.read_parquet(root/"nfl_games.parquet")
    rows=[];failures=[];recovered=0;methods={}
    cols=["game_id","play_id","home_team","away_team","posteam","defteam","play_type","fixed_drive","total_home_score","total_away_score","touchdown","td_team","field_goal_result","extra_point_result","two_point_conv_result","safety","defensive_two_point_conv"]
    for season in sorted(games.season.unique()):
        p=pd.read_parquet(URL.format(season),columns=cols)
        schedule=games[games.season==season].set_index("game_id")
        for gid,g in p.groupby("game_id",sort=False):
            if gid not in schedule.index:continue
            try:
                r=schedule.loc[gid];h,a=norm(r.home_team),norm(r.away_team)
                g=g.sort_values("play_id")
                if g.play_id.duplicated().any():raise ValueError("duplicate play ID")
                sh=g.total_home_score.ffill().fillna(0).to_numpy(float)
                sa=g.total_away_score.ffill().fillna(0).to_numpy(float)
                snapshot_valid=(sh[-1]==r.home_score and sa[-1]==r.away_score)
                dh=np.diff(sh,prepend=0);da=np.diff(sa,prepend=0)
                snapshot_valid=snapshot_valid and not ((dh<0).any() or (da<0).any() or ((dh>0)&(da>0)).any())
                drives={t:set() for t in (h,a)}
                off={t:0 for t in (h,a)};non={t:0 for t in (h,a)};unknown={t:0 for t in (h,a)}
                last_td=None
                for i,x in enumerate(g.itertuples(index=False)):
                    team=norm(x.posteam)
                    if team in drives and x.play_type in ("run","pass") and pd.notna(x.fixed_drive):drives[team].add(x.fixed_drive)
                    if not snapshot_valid:continue
                    points=int(dh[i]+da[i])
                    if not points:continue
                    scorer=h if dh[i]>0 else a
                    if points==6 and x.touchdown==1 and norm(x.td_team)==scorer:
                        category="off" if team==scorer and x.play_type in ("run","pass") else "non"
                        last_td=(scorer,category)
                    elif points==3 and x.field_goal_result=="made":
                        category="off" if team==scorer else "unknown"
                    elif points in (1,2) and (x.extra_point_result=="good" or x.two_point_conv_result=="success"):
                        category=last_td[1] if last_td and last_td[0]==scorer else "unknown"
                    elif points==2 and x.safety==1:
                        category="non"
                    else:category="unknown"
                    {"off":off,"non":non,"unknown":unknown}[category][scorer]+=points
                method="score_snapshots"
                if not snapshot_valid:
                    off,non,unknown=explicit_scoring(g,h,a,{h:r.home_score,a:r.away_score})
                    method="explicit_events"
                    recovered+=1
                methods[method]=methods.get(method,0)+1
                if any(not 3<=len(drives[t])<=30 for t in (h,a)):raise ValueError("invalid drive counts")
                for team,opp,actual in ((h,a,r.home_score),(a,h,r.away_score)):
                    if off[team]+non[team]+unknown[team]!=actual:raise ValueError("score conservation failure")
                for team,opp in ((h,a),(a,h)):
                    rows.append({"game_id":gid,"season":int(season),"gameday":str(r.gameday),"team":team,"opp":opp,"drives":len(drives[team]),"offensive_drive_points":off[team],"nonoffensive_points":non[team],"unclassified_points":unknown[team],"allowed_offensive_drive_points":off[opp],"opponent_drives":len(drives[opp])})
            except Exception as e:failures.append({"game_id":gid,"reason":str(e)})
    f=pd.DataFrame(rows)
    if f.empty or f.duplicated(["game_id","team"]).any():raise ValueError("Invalid drive scoring archive")
    total=float(f[["offensive_drive_points","nonoffensive_points","unclassified_points"]].sum().sum())
    coverage=len(f)/(2*len(games))
    unknown=float(f.unclassified_points.sum()/max(1,total))
    report={"team_games":len(f),"coverage":coverage,"recovered_games":recovered,"reconciliation_methods":methods,"offensive_drive_points":int(f.offensive_drive_points.sum()),"nonoffensive_points":int(f.nonoffensive_points.sum()),"unclassified_points":int(f.unclassified_points.sum()),"unclassified_share":unknown,"failures":failures[:30],"failure_count":len(failures),"limitations":["Field goals and successful conversions assigned to scoring drive; conversion attribution follows most recent recognized touchdown","Scrimmage-drive denominator excludes possessions with no run/pass","Unclassified score events retained separately, never silently assigned","Fallback reconstructs explicit scoring events and requires exact official totals; no inferred missing points","Not yet a predictive model"]}
    f.to_parquet(root/"nfl_drive_scoring_audit.parquet",index=False)
    (root/"nfl_drive_scoring_audit.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
    if coverage<.98 or unknown>.01:raise ValueError("Drive scoring classification quality gate not met")
if __name__=="__main__":main()
