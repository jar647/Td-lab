"""Prepare historical NFL prop inputs without using target participation to select players."""
import json
import os
from pathlib import Path
import pandas as pd
import numpy as np

ALIASES={"OAK":"LV","SD":"LAC","STL":"LA","LAR":"LA","JAC":"JAX","WSH":"WAS"}
def main():
    root=Path("research_lab/local")
    games=pd.read_parquet(root/"nfl_games.parquet").sort_values(["gameday","game_id"])
    p=pd.read_parquet(root/"nfl_player_archive.parquet").sort_values(["gameday","game_id"])
    cases=[]
    validation=os.environ.get('NFL_REPLAY_SAMPLE')=='validation'
    fields={"passAttempts":"attempts","passYards":"passing_yards","rushAttempts":"carries","rushYards":"rushing_yards","targets":"targets","receptions":"receptions","recYards":"receiving_yards"}
    for season,gs in games.groupby("season"):
        gs=gs.reset_index(drop=True)
        original=np.linspace(.35*(len(gs)-1),.98*(len(gs)-1),12).astype(int)
        if validation:
            eligible=[i for i in range(int(.35*(len(gs)-1)),int(.98*(len(gs)-1))+1) if i not in set(original)]
            if len(eligible)<30:raise ValueError('Insufficient disjoint validation targets')
            indices=[eligible[int((j+.5)*len(eligible)/30)] for j in range(30)]
            if len(set(indices))!=30 or set(indices)&set(original):raise ValueError('Validation overlap')
        else:indices=original
        for ix in indices:
            g=gs.iloc[ix]
            home=ALIASES.get(g.home_team,g.home_team);away=ALIASES.get(g.away_team,g.away_team)
            earlier=p[(p.season==season)&(p.gameday<g.gameday)]
            records=[];team_budgets={}
            for team,opp in [(home,away),(away,home)]:
                teamhist=earlier[earlier.team==team]
                recent=teamhist.game_id.drop_duplicates().tail(4)
                ids=set(teamhist.loc[teamhist.game_id.isin(recent),"player_id"])
                passes=float(teamhist.groupby("game_id").attempts.sum().tail(8).mean())
                for pid,h in teamhist[teamhist.player_id.isin(ids)].groupby("player_id"):
                    if len(h)<3:continue
                    h=h.tail(16)
                    last=h.iloc[-1]
                    history=[{"gameId":x.game_id,**{k:int(getattr(x,v)) for k,v in fields.items()}} for x in h.itertuples(index=False)]
                    record={"player_id":str(pid),"player":str(last["name"]),"team":team,"opp":opp,"pos":str(last.position),"season":int(season),"seasonGameStats":history}
                    if np.isfinite(passes) and 12<=passes<=65:record["teamPassAttemptsPerGame"]=passes
                    records.append(record)
                # Team-wide history includes players excluded from the candidate roster.
                recent_team=teamhist[teamhist.game_id.isin(teamhist.game_id.drop_duplicates().tail(8))]
                totals=recent_team[["attempts","targets","receptions","receiving_yards"]].sum()
                if totals.attempts>0 and totals.targets<=totals.attempts and totals.receptions<=totals.targets:
                    team_budgets[team]={"attempts":int(totals.attempts),"targets":int(totals.targets),"receptions":int(totals.receptions),"receivingYards":int(totals.receiving_yards)}
                    # Use common team-game denominators, not conditional player appearances.
                    # Observed event counts are not assertions of roster status.
                    recent_team=recent_team.copy()
                    recent_team["w"]=np.where(recent_team.game_id.isin(recent),2,1)
                    event_cols=["attempts","targets","receptions","receiving_yards"]
                    recent_team[event_cols]=recent_team[event_cols].mul(recent_team.w,axis=0)
                    weighted=recent_team[event_cols].sum()
                    by_player=recent_team.groupby("player_id")[event_cols].sum()
                    if weighted.attempts>=100 and 0<weighted.targets<=weighted.attempts and 0<weighted.receptions<=weighted.targets:
                        team_budgets[team]["shareEvidence"]={"attempts":int(weighted.attempts),"targets":int(weighted.targets),"receptions":int(weighted.receptions),"receivingYards":int(weighted.receiving_yards),"players":{str(pid):{"targets":int(x.targets),"receptions":int(x.receptions),"yards":int(x.receiving_yards)} for pid,x in by_player.iterrows()}}
            actual=p[p.game_id==g.game_id]
            outcomes=[{"id":str(x.player_id),"team":x.team,"pos":x.position,"passYards":int(x.passing_yards),"rushYards":int(x.rushing_yards),"recYards":int(x.receiving_yards),"receptions":int(x.receptions),"rushRecYards":int(x.rushing_yards+x.receiving_yards)} for x in actual.itertuples(index=False)]
            if any(h["gameId"]==g.game_id for r in records for h in r["seasonGameStats"]):raise ValueError("Target leakage")
            cases.append({"game":g.game_id,"season":int(season),"records":records,"teamBudgets":team_budgets,"outcomes":outcomes})
    if validation and len(cases)!=300:raise ValueError("Unexpected validation game count")
    (root/"nfl_player_replay_inputs.json").write_text(json.dumps(cases,allow_nan=False))
    print("Prepared prior-only NFL replay cases:",len(cases))
if __name__=="__main__":main()
