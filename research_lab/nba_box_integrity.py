"""Audit archive values before permitting any historical possession replay."""
import json
from pathlib import Path
import numpy as np
import pandas as pd

KEY=["game_id","team_id"]
SHOOT=["field_goals_made","field_goals_attempted","three_point_field_goals_made","three_point_field_goals_attempted","free_throws_made","free_throws_attempted"]
def numeric(frame,columns):
    missing=set(columns)-set(frame.columns)
    if missing:raise ValueError(f"Missing required box columns: {missing}")
    return frame[columns].apply(pd.to_numeric,errors="coerce")
def shooting(s):
    fgm,fga,tm,ta,ftm,fta=(s[k] for k in SHOOT)
    return s.notna().all(axis=1)&(s>=0).all(axis=1)&(s%1==0).all(axis=1)&(fgm<=fga)&(tm<=ta)&(tm<=fgm)&(ta<=fga)&(fgm-tm<=fga-ta)&(ftm<=fta)
def parse_minutes(value):
    try:
        if ":" in str(value):
            m,s=map(float,str(value).split(":"))
            if not 0<=s<60:return np.nan
            return m+s/60
        return float(value)
    except (TypeError,ValueError):return np.nan

def main():
    out=Path("research_lab/local")
    g=pd.read_parquet(out/"nba_games.parquet")
    t=pd.read_parquet(out/"nba_team_box_archive.parquet")
    p=pd.read_parquet(out/"nba_player_box_archive.parquet")
    home=g[["game_id","season","home_team","home_score"]].rename(columns={"home_team":"team_id","home_score":"score"})
    away=g[["game_id","season","away_team","away_score"]].rename(columns={"away_team":"team_id","away_score":"score"})
    expected=pd.concat([home,away],ignore_index=True)
    ts=numeric(t,SHOOT+["team_score","offensive_rebounds","defensive_rebounds","assists","total_turnovers"])
    t["team_valid"]=shooting(ts[SHOOT])&ts.notna().all(axis=1)&(ts>=0).all(axis=1)&(2*ts.field_goals_made+ts.three_point_field_goals_made+ts.free_throws_made==ts.team_score)
    t["box_score"]=ts.team_score
    t["possessions_proxy"]=ts.field_goals_attempted+.44*ts.free_throws_attempted-ts.offensive_rebounds+ts.total_turnovers
    t["team_valid"] &= t.possessions_proxy.between(60,180)
    # Never treat missing or unparseable minutes as zero for active players.
    if not {"minutes","did_not_play"}<=set(p.columns):raise ValueError("Missing player availability/minute fields")
    p["parsed_minutes"]=p.minutes.map(parse_minutes)
    dnp=p.did_not_play.astype(str).str.lower()
    active=p[dnp.isin(["false","0"])].copy()
    unknown=p[~dnp.isin(["true","1","false","0"])].groupby(KEY).size().rename("unknown_dnp")
    ps=numeric(active,SHOOT+["points","offensive_rebounds","defensive_rebounds","assists","rebounds","turnovers"])
    # Only explicitly all-zero nonstarters with source placeholder minutes can be excluded as nonparticipants.
    zero_placeholder=(active.minutes.isna()|active.minutes.astype(str).str.strip().eq("--"))&active.starter.astype(str).str.lower().isin(["false","0"])&ps.eq(0).all(axis=1)
    print("ZERO_STAT_PLACEHOLDER_COUNT:",int(zero_placeholder.sum()),flush=True)
    # Unresolved nonparticipants are omitted only from numeric aggregation; both teams must still reconcile.
    active=active.loc[~zero_placeholder].copy();ps=ps.loc[active.index]
    active["player_valid"]=shooting(ps[SHOOT])&ps.notna().all(axis=1)&(ps>=0).all(axis=1)&active.parsed_minutes.between(0,75)&(ps%1==0).all(axis=1)&(ps.rebounds==ps.offensive_rebounds+ps.defensive_rebounds)&(2*ps.field_goals_made+ps.three_point_field_goals_made+ps.free_throws_made==ps.points)
    print("INVALID_PLAYER_SAMPLES:",active.loc[~active.player_valid,["game_id","team_id","athlete_id","minutes","starter","did_not_play"]+list(ps.columns)].head(25).to_json(orient="records"),flush=True)
    print("INVALID_PLAYER_REASON_COUNTS:",json.dumps({"missing":int((~ps.notna().all(axis=1)).sum()),"shooting":int((~shooting(ps[SHOOT])).sum()),"minutes":int((~active.parsed_minutes.between(0,75)).sum()),"rebound_mismatch":int((ps.rebounds!=ps.offensive_rebounds+ps.defensive_rebounds).sum())}),flush=True)
    active["player_points"]=ps.points
    active["rounded_minutes"]=(active.parsed_minutes%1==0)
    agg=active.groupby(KEY).agg(player_points=("player_points","sum"),minutes=("parsed_minutes","sum"),players=("player_valid","size"),all_players_valid=("player_valid","all"),rounded_minutes=("rounded_minutes","sum")).reset_index()
    audit=expected.merge(t[KEY+["box_score","team_valid","possessions_proxy"]],on=KEY,how="left",validate="one_to_one").merge(agg,on=KEY,how="left",validate="one_to_one").merge(unknown.reset_index(),on=KEY,how="left",validate="one_to_one")
    # Regulation 240 minutes, plus 25 per OT. Allow source rounding per player.
    audit["ot_estimate"]=((audit.minutes-240)/25).round()
    audit["minutes_error"]=(audit.minutes-240-25*audit.ot_estimate).abs()
    audit["minutes_ok"]=audit.ot_estimate.between(0,6)&(audit.minutes_error<=.51*audit.rounded_minutes+1)
    audit["score_ok"]=(audit.score==audit.box_score)&(audit.score==audit.player_points)
    audit["valid_side"]=audit.team_valid.eq(True)&audit.all_players_valid.eq(True)&audit.score_ok&audit.minutes_ok&audit.players.ge(5)&audit.unknown_dnp.fillna(0).eq(0)
    paired=audit.groupby("game_id").agg(sides=("valid_side","size"),valid=("valid_side","all"),ot_levels=("ot_estimate","nunique"))
    paired["accepted"]=(paired.sides==2)&paired.valid&(paired.ot_levels==1)
    accepted=paired.index[paired.accepted]
    audit["accepted"]=audit.game_id.isin(accepted)
    report={"games":len(g),"accepted":len(accepted),"coverage":len(accepted)/len(g),"by_season":{str(s):{"games":int(len(x)//2),"accepted":int(x.accepted.sum()//2),"coverage":float(x.accepted.mean())} for s,x in audit.groupby("season")},"failed_side_checks":{"team":int((~audit.team_valid.eq(True)).sum()),"player":int((~audit.all_players_valid.eq(True)).sum()),"score":int((~audit.score_ok).sum()),"minutes":int((~audit.minutes_ok).sum())},"limitations":["Overtime inferred from player minutes and agreement across teams; independent period data not available","Minutes tolerance allows source rounding; does not establish pregame lineup knowledge","Possessions are a box-score proxy, not play-by-play counts"]}
    audit.to_parquet(out/"nba_box_integrity.parquet",index=False)
    print("QUARANTINE_SAMPLE:",audit.loc[~audit.accepted].head(20).to_json(orient="records"),flush=True)
    audit[~audit.accepted].to_csv(out/"nba_box_quarantine.csv",index=False)
    (out/"nba_box_integrity.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
    if any(x["coverage"]<.98 for x in report["by_season"].values()):raise ValueError("NBA box integrity below 98% in at least one season; inspect quarantine")
if __name__=="__main__":main()
