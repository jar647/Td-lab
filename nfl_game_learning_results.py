"""Postgame-only NFL team statistics, aligned with the matchup model's play filter."""
from collections import defaultdict
from nfl_matchup_research import _eligible_rows, _finite


def completed_game_stats(raw, finals, season):
    """Use finalized schedule IDs and reconciled PBP score totals; never a feature input."""
    matched = defaultdict(list)
    score_max = {}
    for row in raw:
        game = str(row.get('game_id', ''))
        if game not in finals:
            continue
        matched[game].append(row)
        h, a = _finite(row.get('total_home_score')), _finite(row.get('total_away_score'))
        if h is not None and a is not None:
            old = score_max.get(game, (0, 0))
            score_max[game] = (max(old[0], h), max(old[1], a))
    out = {}
    for game, rows in matched.items():
        final = finals[game]
        if score_max.get(game) != (final['home'], final['away']):
            continue
        eligible = _eligible_rows(rows, season, 30)
        teams = {}
        for team, opponent in ((final['home_team'], final['away_team']), (final['away_team'], final['home_team'])):
            own = [r for r in eligible if r['offense'] == team and r['defense'] == opponent]
            rush = [r for r in own if r['mode'] == 'run']
            passing = [r for r in own if r['mode'] == 'pass']
            if len(own) < 25 or not rush or not passing or any(r['yards'] is None for r in own):
                break
            teams[team] = {'plays': len(own), 'rush_attempts': len(rush), 'pass_plays': len(passing),
                           'rush_yards': sum(r['yards'] for r in rush),
                           'net_pass_yards': sum(r['yards'] for r in passing)}
        if len(teams) == 2 and len(eligible) == sum(t['plays'] for t in teams.values()):
            out[game] = {'teams': teams, 'pace': sum(t['plays'] for t in teams.values()),
                         'source': 'nflverse PBP, schedule-score reconciled',
                         'definition': 'Eligible run/pass plays with EPA, including sacks; full game, not regulation-normalized.'}
    return out
