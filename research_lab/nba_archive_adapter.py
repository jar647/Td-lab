"""Only accepted archive games enter the historical engine feed. No target-game features."""
import json
from pathlib import Path
import pandas as pd
from research_lab.nba_box_integrity import parse_minutes

def main():
    root=Path("research_lab/local")
    audit=pd.read_parquet(root/"nba_box_integrity.parquet")
    coverage=audit.groupby("season").accepted.mean()
    eligible=set(coverage[coverage>=.98].index)
    excluded=sorted(int(s) for s in set(coverage.index)-eligible)
    if not eligible:raise ValueError("No season satisfies the original 98% gate")
    accepted=set(audit.loc[audit.accepted & audit.season.isin(eligible),"game_id"])
    scope={"mode":"validated-season exploratory replay","eligible_seasons":sorted(int(s) for s in eligible),"excluded_seasons":excluded,"accepted_games":len(accepted),"season_threshold":.98,"full_archive_cleared":not excluded}
    (root/"nba_archive_replay_scope.json").write_text(json.dumps(scope,indent=2))
    print(json.dumps(scope),flush=True)
    games=pd.read_parquet(root/"nba_games.parquet")
    teams=pd.read_parquet(root/"nba_team_box_archive.parquet")
    players=pd.read_parquet(root/"nba_player_box_archive.parquet")
    timestamps=teams.loc[teams.game_id.isin(accepted),["game_id","game_date_time"]].copy()
    timestamps["tip"]=pd.to_datetime(timestamps.game_date_time,utc=True,errors="raise")
    if timestamps.groupby("game_id").tip.nunique().ne(1).any():raise ValueError("Conflicting team tipoff times")
    tips=timestamps.groupby("game_id").tip.first().to_dict()
    games=games[games.game_id.isin(accepted)]
    players=players[players.game_id.isin(accepted)]
    def boolean(v):return str(v).lower() in ("true","1")
    def count(v):
        if pd.isna(v) or float(v)<0 or float(v)%1:raise ValueError("Invalid count")
        return int(v)
    def pair(m,a):return f"{count(m)}-{count(a)}"
    boxes={}; missing_dnp_id=0
    for p in players.itertuples(index=False):
        # Match the integrity gate and the existing engine nonparticipant rule.
        zero_fields=("field_goals_made","field_goals_attempted","three_point_field_goals_made","three_point_field_goals_attempted","free_throws_made","free_throws_attempted","points","offensive_rebounds","defensive_rebounds","assists","rebounds","turnovers")
        placeholder=(pd.isna(p.minutes) or str(p.minutes).strip()=="--") and not boolean(p.starter) and all(pd.notna(getattr(p,k)) and float(getattr(p,k))==0 for k in zero_fields)
        if placeholder:continue # Unknown participation; do not turn into a confirmed DNP.
        dnp=boolean(p.did_not_play)
        if pd.isna(p.athlete_id):
            if dnp and not boolean(p.starter):
                missing_dnp_id+=1
                continue # Anonymous nonparticipant cannot establish player-level history.
            raise ValueError(f"Missing active player identity: game={p.game_id}, team={p.team_id}, name={p.athlete_display_name}")
        row={"id":str(int(p.athlete_id)),"team":str(int(p.team_id)),"name":str(p.athlete_display_name),"starter":boolean(p.starter),"didNotPlay":dnp}
        if not dnp:
            row["stats"]={"MIN":parse_minutes(p.minutes),"FG":pair(p.field_goals_made,p.field_goals_attempted),"3PT":pair(p.three_point_field_goals_made,p.three_point_field_goals_attempted),"FT":pair(p.free_throws_made,p.free_throws_attempted),"OREB":count(p.offensive_rebounds),"DREB":count(p.defensive_rebounds),"REB":count(p.rebounds),"AST":count(p.assists),"TO":count(p.turnovers),"PTS":count(p.points),"STL":count(p.steals) if pd.notna(p.steals) else None,"BLK":count(p.blocks) if pd.notna(p.blocks) else None}
        else:row["stats"]={}
        boxes.setdefault(p.game_id,[]).append(row)
    result=[]
    for g in games.itertuples(index=False):
        tip=tips[g.game_id]
        if pd.isna(tip):raise ValueError("Missing game tip")
        result.append({"id":str(int(g.game_id)),"date":tip.isoformat(),"season":int(g.season),"season_type":2,"status":"STATUS_FINAL","home":str(int(g.home_team)),"away":str(int(g.away_team)),"players":boxes[g.game_id],"official_home_score":int(g.home_score),"official_away_score":int(g.away_score)})
    dest=Path("/tmp/prop-shop-nba-archive.json")
    dest.write_text(json.dumps({"games":result},allow_nan=False,separators=(",",":")))
    print(json.dumps({"adapted_games":len(result),"player_rows":sum(len(g["players"]) for g in result),"destination":str(dest),"anonymous_dnp_rows_omitted":missing_dnp_id}))
if __name__=="__main__":main()
