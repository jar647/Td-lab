"""Replay the published score baseline, not the full context or prop simulator."""
import ast
import json
from pathlib import Path
import pandas as pd
from research_lab.rolling_baseline import benchmark, summarize

def load_score_functions():
    source=Path("game_picks.py").read_text()
    tree=ast.parse(source)
    constants={"LEAGUE_POINTS","PRIOR_GAMES","HOME_ADVANTAGE_POINTS"}
    functions={"team_rates","score_projection"}
    selected=[n for n in tree.body if (isinstance(n,ast.FunctionDef) and n.name in functions) or (isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id in constants for t in n.targets))]
    env={"pd":pd}
    exec(compile(ast.Module(body=selected,type_ignores=[]),"game_picks.py","exec"),env)
    if not (constants|functions)<=env.keys(): raise ValueError("Production baseline changed")
    return env["team_rates"],env["score_projection"]

def main():
    out=Path("research_lab/local")
    df=pd.read_parquet(out/"nfl_games.parquet")
    parts=df.game_id.str.extract(r"^(\d{4})_(\d{2})_")
    if parts.isna().any().any() or not (parts[0].astype(int)==df.season).all(): raise ValueError("Unexpected game ID format")
    df["week"]=parts[1].astype(int)
    rates,project=load_score_functions()
    rolling=benchmark(df,"gameday").set_index("game_id")
    rows=[]
    for (season,week),group in df.groupby(["season","week"]):
        prior=df[(df.season==season)&(df.week<week)]
        for r in group.itertuples(index=False):
            if r.game_id not in rolling.index: continue
            h,a=project(rates(prior,r.home_team),rates(prior,r.away_team))
            b=rolling.loc[r.game_id]
            rows.append(dict(game_id=r.game_id,season=int(season),margin_error=h-a-(r.home_score-r.away_score),total_error=h+a-r.home_score-r.away_score,home_error=h-r.home_score,away_error=a-r.away_score,market_margin_error=b.market_margin_error,market_total_error=b.market_total_error))
    result=pd.DataFrame(rows)
    paired=rolling.loc[result.game_id]
    report={"kind":"exact production score baseline functions, season-week replay; excludes advanced context and player simulations","production_baseline":summarize(result),"rolling_baseline_same_games":summarize(paired),"by_season":{str(s):summarize(g) for s,g in result.groupby("season")},"limitations":["Week-level history assumes earlier weeks completed; postponed games require explicit completion timestamps","No historical lineup or injury context","Market capture times unverified"]}
    (out/"nfl_production_replay.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__": main()
