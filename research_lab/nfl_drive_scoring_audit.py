"""Research-only NFL drive scoring audit; use exact score increments and explicit scoring events."""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.nfl_epa_replay import URL

ALIASES={"OAK":"LV","SD":"LAC","STL":"LA","LAR":"LA","JAC":"JAX","WSH":"WAS"}
def norm(x):
    return ALIASES.get(x,x)
def main():
    root=Path("research_lab/local")
    games=pd.read_parquet(root/"nfl_games.parquet")
    rows=[];failures=[]
    cols=["game_id","play_id","home_team","away_team","posteam","play_type","fixed_drive","total_home_score","total_away_score","touchdown","td_team","field_goal_result","extra_point_result","two_point_conv_result","safety"]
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
                if sh[-1]!=r.home_score or sa[-1]!=r.away_score:raise ValueError("final score mismatch")
                dh=np.diff(sh,prepend=0);da=np.diff(sa,prepend=0)
                if (dh<0).any() or (da<0).any() or ((dh>0)&(da>0)).any():raise ValueError("ambiguous score progression")
                drives={t:set() for t in (h,a)}
                off={t:0 for t in (h,a)};non={t:0 for t in (h,a)};unknown={t:0 for t in (h,a)}
                last_td=None
                for i,x in enumerate(g.itertuples(index=False)):
                    team=norm(x.posteam)
                    if team in drives and x.play_type in ("run","pass") and pd.notna(x.fixed_drive):drives[team].add(x.fixed_drive)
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
    report={"team_games":len(f),"coverage":coverage,"offensive_drive_points":int(f.offensive_drive_points.sum()),"nonoffensive_points":int(f.nonoffensive_points.sum()),"unclassified_points":int(f.unclassified_points.sum()),"unclassified_share":unknown,"failures":failures[:30],"failure_count":len(failures),"limitations":["Field goals and successful conversions assigned to scoring drive; conversion attribution follows most recent recognized touchdown","Scrimmage-drive denominator excludes possessions with no run/pass","Unclassified score events retained separately, never silently assigned","Not yet a predictive model"]}
    f.to_parquet(root/"nfl_drive_scoring_audit.parquet",index=False)
    (root/"nfl_drive_scoring_audit.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
    if coverage<.98 or unknown>.01:raise ValueError("Drive scoring classification quality gate not met")
if __name__=="__main__":main()
