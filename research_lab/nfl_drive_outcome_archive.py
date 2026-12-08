"""Explicit drive scoring events, reconciled to official game totals."""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from research_lab.nfl_drive_scoring_audit import norm
from research_lab.nfl_epa_replay import URL

OUTCOMES=(0,3,6,7,8)
def reconstruct(g,home,away,expected,return_drives=False):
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
    return (result,drives) if return_drives else result

def regulation(g,home,away,expected,return_drives=False):
    """Use the last regulation scoreboard when audited play-by-play has overtime."""
    if g.qtr.isna().all():raise ValueError("Quarter unavailable")
    if not g.qtr.gt(4).any():return reconstruct(g,home,away,expected,return_drives=return_drives)
    plays=g[g.qtr.le(4)]
    scoreboard=plays.sort_values("play_id")[["total_home_score","total_away_score"]].dropna()
    if scoreboard.empty:raise ValueError("Missing regulation scoreboard")
    h,a=scoreboard.iloc[-1]
    if h!=a or h>expected[home] or a>expected[away]:
        raise ValueError("Invalid regulation overtime boundary")
    return reconstruct(plays,home,away,{home:int(h),away:int(a)},return_drives=return_drives)

def drive_templates(g,ledger):
    """Historical drive outcomes linked to observed pre-drive state and workload.
    A pass-type play includes sacks; it is a dropback proxy, not pass attempts.
    Unknown or invalid context is excluded from state-conditioned research.
    """
    records=[]
    plays=g[g.qtr.le(4)&g.play_type.ne("no_play")].copy()
    plays["team"]=plays.posteam.map(norm)
    for (team,drive),d in plays.groupby(["team","fixed_drive"],sort=False):
        if team not in ledger or drive not in ledger[team]:continue
        d=d.sort_values("play_id")
        relevant=d[d.play_type.isin(["run","pass"])|d.field_goal_result.eq("made").fillna(False)]
        if relevant.empty:raise ValueError("Missing audited drive plays")
        first=relevant.iloc[0]
        sec=first.game_seconds_remaining
        margin=first.posteam_score-first.defteam_score
        if not np.isfinite(sec) or not np.isfinite(margin) or not 0<=sec<=3600 or abs(margin)>100:
            raise ValueError("Missing or invalid pre-drive score state")
        runs=int(d.play_type.eq("run").sum())
        passes=int(d.play_type.eq("pass").sum())
        records.append({"team":team,"drive_id":float(drive),"first_play":int(first.play_id),"seconds_remaining":int(sec),"start_margin":int(margin),"points":ledger[team][drive],"run_plays":runs,"pass_plays":passes,"scrimmage_plays":runs+passes})
    for team,drives in ledger.items():
        subset=[r for r in records if r["team"]==team]
        if len(subset)!=len(drives) or sum(r["points"] for r in subset)!=sum(drives.values()):
            raise ValueError("Drive template conservation")
    return sorted(records,key=lambda r:r["first_play"])

def main():
    root=Path("research_lab/local")
    games=pd.read_parquet(root/"nfl_games.parquet")
    rows=[];failures=[];templates=[];template_failures=[]
    cols=["game_id","play_id","posteam","defteam","play_type","fixed_drive","touchdown","td_team","field_goal_result","extra_point_result","two_point_conv_result","safety","defensive_two_point_conv","qtr","total_home_score","total_away_score","posteam_score","defteam_score","game_seconds_remaining"]
    for season in sorted(games.season.unique()):
        p=pd.read_parquet(URL.format(season),columns=cols)
        schedule=games[games.season==season].set_index("game_id")
        for gid,g in p.groupby("game_id",sort=False):
            if gid not in schedule.index:continue
            r=schedule.loc[gid];h,a=norm(r.home_team),norm(r.away_team)
            try:
                if g.play_id.duplicated().any():raise ValueError("Duplicate play")
                z=reconstruct(g,h,a,{h:r.home_score,a:r.away_score})
                reg,ledger=regulation(g,h,a,{h:r.home_score,a:r.away_score},return_drives=True)
                for t,o,side in ((h,a,"home"),(a,h,"away")):
                    rows.append({"game_id":gid,"season":int(season),"week":int(gid.split("_")[1]),"gameday":str(r.gameday),"team":t,"opp":o,"side":side,**z[t],**{"reg_"+k:v for k,v in reg[t].items()}})
                try:
                    local=drive_templates(g,ledger)
                    for d in local:
                        templates.append({"game_id":gid,"season":int(season),"week":int(gid.split("_")[1]),"gameday":str(r.gameday),"opp":a if d["team"]==h else h,**d})
                except Exception as e:
                    template_failures.append({"game_id":gid,"season":int(season),"reason":str(e)})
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
    t=pd.DataFrame(templates)
    if t.empty or t.duplicated(["game_id","team","drive_id"]).any():raise ValueError("Invalid template archive")
    actual=t.groupby(["game_id","team"]).agg(drives=("drive_id","size"),points=("points","sum"))
    expected=f.set_index(["game_id","team"]).loc[actual.index]
    if not actual.drives.eq(expected.reg_drives).all() or not actual.points.eq(sum(v*expected["reg_n"+str(v)] for v in OUTCOMES)).all():raise ValueError("Template archive score conservation")
    if not t.scrimmage_plays.eq(t.run_plays+t.pass_plays).all():raise ValueError("Template workload conservation")
    tcoverage=t.game_id.nunique()/f.game_id.nunique()
    # State and scoring conditioned averages are diagnostics, not forecast features from the target.
    t["phase"]=np.where(t.seconds_remaining<=900,"fourth",np.where(t.seconds_remaining<=1800,"third","first_half"))
    t["state"]=np.select([t.start_margin<=-8,t.start_margin>=8],["trail8","lead8"],default="within7")
    summary=t.groupby(["phase","state"]).agg(drives=("points","size"),pass_plays=("pass_plays","sum"),run_plays=("run_plays","sum"),mean_points=("points","mean")).reset_index()
    summary["pass_share"]=summary.pass_plays/(summary.pass_plays+summary.run_plays).clip(lower=1)
    tr={"games":int(t.game_id.nunique()),"drives":len(t),"coverage_of_audited_games":tcoverage,"failures":template_failures[:30],"failure_count":len(template_failures),"state_summary":summary.to_dict("records"),"limitations":["Historical start score and clock are observed context for training only; never target-game forecast inputs","Pass-type plays proxy dropbacks, not official pass attempts; rush-type plays exclude kneels when separately tagged","Drive template scoring reconciles to regulation offensive points, not nonoffensive points","No player attribution yet"]}
    t.to_parquet(root/"nfl_drive_templates.parquet",index=False)
    (root/"nfl_drive_templates.json").write_text(json.dumps(tr,indent=2));print(json.dumps(tr,indent=2))
    if tcoverage<.95:raise ValueError("Insufficient state-conditioned drive template coverage")
if __name__=="__main__":main()
