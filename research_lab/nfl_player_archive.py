"""NFLverse weekly offensive player records, aligned to completed schedule games."""
import json
from pathlib import Path
import numpy as np
import pandas as pd

URL="https://github.com/nflverse/nflverse-data/releases/download/stats_player/stats_player_week_{}.parquet"
ALIASES={"OAK":"LV","SD":"LAC","STL":"LA","LAR":"LA","JAC":"JAX","WSH":"WAS"}
COUNTS=["attempts","completions","carries","targets","receptions"]
YARDS=["passing_yards","rushing_yards","receiving_yards"]

def main():
    root=Path("research_lab/local")
    games=pd.read_parquet(root/"nfl_games.parquet")
    home=games[["game_id","season","gameday","home_team","away_team"]].rename(columns={"home_team":"team","away_team":"opp"})
    away=games[["game_id","season","gameday","home_team","away_team"]].rename(columns={"away_team":"team","home_team":"opp"})
    sides=pd.concat([home,away],ignore_index=True)
    sides["join_team"]=sides.team.replace(ALIASES)
    sides["join_opp"]=sides.opp.replace(ALIASES)
    frames=[];sources=[]
    for season in sorted(games.season.unique()):
        url=URL.format(season)
        p=pd.read_parquet(url)
        required={"player_id","position","season","week","season_type","game_id","team","opponent_team",*COUNTS,*YARDS}
        if not required<=set(p.columns):raise ValueError(f"Missing NFL stats schema {season}: {required-set(p.columns)}")
        name="player_display_name" if "player_display_name" in p else "player_name"
        p=p.loc[p.season_type.eq("REG") & p.position.isin(["QB","RB","WR","TE"]),list(required)+[name]].rename(columns={name:"name"})
        p["join_team"]=p.team.replace(ALIASES)
        p["join_opp"]=p.opponent_team.replace(ALIASES)
        frames.append(p);sources.append({"season":int(season),"url":url,"offensive_rows":len(p)})
    raw=pd.concat(frames,ignore_index=True)
    if raw.duplicated(["game_id","player_id"]).any():raise ValueError("Duplicate NFL player-game identities")
    merged=raw.merge(sides[["game_id","season","join_team","join_opp","gameday"]],on=["game_id","season","join_team","join_opp"],how="left",validate="many_to_one")
    values=merged[COUNTS+YARDS].apply(pd.to_numeric,errors="coerce")
    valid=merged.gameday.notna()&merged.player_id.notna()&values.notna().all(axis=1)&np.isfinite(values).all(axis=1)&(values%1==0).all(axis=1)&(values[COUNTS]>=0).all(axis=1)&(values.completions<=values.attempts)&(values.receptions<=values.targets)
    valid &= (values.attempts.ne(0)|values.passing_yards.eq(0))&(values.carries.ne(0)|values.rushing_yards.eq(0))&(values.receptions.ne(0)|values.receiving_yards.eq(0))
    rejected=merged.loc[~valid].copy()
    accepted=merged.loc[valid].copy()
    accepted[COUNTS+YARDS]=values.loc[valid]
    accepted["team"]=accepted.join_team
    accepted["opp"]=accepted.join_opp
    coverage={}
    for season,g in games.groupby("season"):
        expected=set(g.game_id)
        a=accepted[accepted.season==season]
        team_counts=a.groupby("game_id").team.nunique()
        complete=set(team_counts[team_counts==2].index)
        coverage[str(season)]={"games":len(expected),"two_sided":len(complete&expected),"coverage":len(complete&expected)/len(expected),"player_rows":len(a)}
    report={"accepted_rows":len(accepted),"rejected_rows":len(rejected),"sources":sources,"by_season":coverage,"limitations":["Weekly stats are retrospective, not pregame roster or injury snapshots","A missing player row does not establish inactivity or a zero-stat appearance","Receiving targets and carry records are provider-defined","Coverage measures two-sided player records, not complete participation"]}
    accepted.to_parquet(root/"nfl_player_archive.parquet",index=False)
    rejected.to_csv(root/"nfl_player_quarantine.csv",index=False)
    (root/"nfl_player_archive.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
    if any(x["coverage"]<.98 for x in coverage.values()):raise ValueError("NFL player archive below 98% game coverage")
    if len(rejected)/max(1,len(raw))>.02:raise ValueError("NFL player row integrity below 98%")
if __name__=="__main__":main()
