"""Research-only market residual correction. Never replaces the independent engine.

NFL public schedule closing lines are retrospective proxies, not guaranteed Hard
Rock prices. Both the independent rating and residual correction see prior
completed weeks only. A candidate failing the market benchmark is rejected.
"""
import argparse
import json
from collections import defaultdict
import numpy as np
import pandas as pd
from spread_strength_candidate import nfl_forecasts, ats_probabilities, metrics


def predict(schedule):
    ratings = nfl_forecasts(schedule, .5, .11, .06)
    rows = ratings.merge(schedule[['game_id', 'home_team', 'away_team']],
                         left_on='id', right_on='game_id', validate='one_to_one')
    rows = rows[rows.market.notna() & rows.prediction.notna()].copy()
    team = defaultdict(float)
    training_x, training_y, forecasts = [], [], []
    prior_year = None
    for (year, week), games in rows.groupby(['season', 'week'], sort=True):
        if prior_year is not None and year != prior_year:
            for t in team:
                team[t] *= .5
        prior_year = year
        # Fixed conservative coefficients/limits; no tuning against recent results.
        if len(training_y) >= 400:
            X, y = np.asarray(training_x), np.asarray(training_y)
            beta = np.linalg.solve(X.T @ X + np.eye(4)*100, X.T @ y)
        else:
            beta = np.zeros(4)
        updates = []
        for r in games.itertuples():
            z = np.array([1., (r.prediction-r.market)/10, r.market/10,
                          (team[r.home_team]-team[r.away_team])/5])
            delta = float(np.clip(z @ beta, -3, 3))
            forecasts.append(dict(id=r.id, season=year, week=week, actual=r.actual,
                                  market=r.market, independent=r.prediction,
                                  prediction=r.market+delta, correction=delta,
                                  home_price=r.home_price, away_price=r.away_price))
            if np.isfinite(r.actual):
                updates.append((z, r.actual-r.market, r.home_team, r.away_team))
        # No current-week outcomes enter current-week forecasts.
        for z, e, h, a in updates:
            training_x.append(z)
            training_y.append(e)
            team[h] += .05*(np.clip(e, -25, 25)-team[h])
            team[a] += .05*(-np.clip(e, -25, 25)-team[a])
    return pd.DataFrame(forecasts)


def report(schedule):
    rows = ats_probabilities(predict(schedule))
    out = {'status': 'research_only', 'promotion_allowed': False,
           'source': 'Public historical closing spread proxy; recent sample reused',
           'samples': {}}
    for label, lo, hi in [('development', 2017, 2019), ('validation', 2020, 2022),
                          ('recent_reused', 2023, 2099)]:
        sample = rows[rows.season.between(lo, hi)].dropna(subset=['actual'])
        result = metrics(sample)
        if len(sample):
            result['independent_margin_mae'] = float(abs(sample.independent-sample.actual).mean())
            result['mean_absolute_correction'] = float(abs(sample.correction).mean())
        out['samples'][label] = result
    return out


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--schedule', required=True)
    args = p.parse_args()
    print(json.dumps(report(pd.read_csv(args.schedule, low_memory=False)),
                     indent=2, allow_nan=False))
