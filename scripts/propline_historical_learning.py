"""Retrospective, as-of historical market learning from genuine frozen forecasts.
No requests, raw quote output, model mutation, or historical input fabrication.
Closing quotes are a late-pregame benchmark, not an earlier executable price.
"""
import collections
import datetime as dt
import math
import random

from scripts.propline_game_benchmark import (
    first_rows, matching_events, main_pair, implied, stamp,
)

WEIGHTS = (0., .25, .5, 1.)
MIN_TRAIN = 40
MIN_TEST = 40
MIN_DAYS = 10


def mean(values):
    values = list(values)
    return sum(values) / len(values) if values else None


def rounded(value):
    return round(value, 5) if value is not None else None


def samples(rows, events):
    """Reconstruct only from immutable 100k forecasts and pregame market facts.
    Separate model versions/cohorts; one physical fixture per cohort, regardless
    of model version. Earliest capture wins without shopping based on results.
    """
    groups = collections.defaultdict(list)
    coverage = collections.Counter()
    seen = set()
    for row in sorted(first_rows(rows), key=lambda r: (stamp(r['captured_at']), str(r['game_id']))):
        matches = matching_events(row, events)
        if len(matches) != 1:
            coverage['unmatched_or_ambiguous'] += 1
            continue
        event = matches[0]
        fixture = (row['sport'], row['cohort'], str(event['provider_event_id']))
        if fixture in seen:
            coverage['duplicate_fixture'] += 1
            continue
        seen.add(fixture)
        coverage['matched_games'] += 1
        start = min(stamp(row['starts_at']), stamp(event['commence_time']))
        # A provider kickoff can precede the model's scheduled timestamp.
        # Both the frozen forecast and grade must respect the stricter boundary.
        if stamp(row['captured_at']) >= start or stamp(row['graded_at']) < max(stamp(row['starts_at']), stamp(event['commence_time'])):
            coverage['invalid_fixture_timing'] += 1
            continue
        # PropLine caps closing_last_seen_at at kickoff. The price itself
        # must have been first recorded strictly before kickoff; a capped
        # sighting at kickoff isn't a newly observed price. If no sighting
        # exists, require the recorded price itself to be within ten minutes.
        safe = {**event, 'closing': [q for q in (event.get('closing') or [])
            if stamp(q.get('closing_at')) and stamp(q['closing_at']) < start
            and ((stamp(q.get('closing_last_seen_at')) is not None
                  and stamp(q['closing_at']) <= stamp(q['closing_last_seen_at']) <= start)
                 or (q.get('closing_last_seen_at') is None
                     and start-stamp(q['closing_at']) <= dt.timedelta(minutes=10)))]}
        f = row['forecast']; h, a = row['actual_home'], row['actual_away']
        day = start.date().isoformat()
        cutoff = start.replace(hour=0, minute=0, second=0, microsecond=0)
        for market in ('spreads', 'totals', 'h2h'):
            pair = main_pair(row, safe, market)
            if pair is None:
                coverage['missing_'+market] += 1
                continue
            probabilities = [implied(q[1]) for q in pair]
            book_p = probabilities[0] / sum(probabilities)
            if market == 'h2h':
                p = f['probabilities']; den = p['home'] + p['away']
                if not den or h == a:
                    coverage['moneyline_ties_or_undefined'] += 1
                    continue
                model, line, actual = p['home']/den, book_p, float(h>a)
            else:
                model = f['margin' if market == 'spreads' else 'total']
                line = -pair[0][0] if market == 'spreads' else pair[0][0]
                actual = h-a if market == 'spreads' else h+a
            values = [(1-w)*model+w*line for w in WEIGHTS]
            group = (row['sport'], row['cohort'], row['model_version'],
                     str(row.get('engine_version') or row['model_version']), market)
            groups[group].append(dict(day=day, cutoff=cutoff, graded=stamp(row['graded_at']),
                actual=actual, line=line, book_p=book_p, values=values))
    return groups, dict(coverage)


def point_loss(sample, i, market):
    error = sample['values'][i]-sample['actual']
    return error*error if market == 'h2h' else abs(error)


def probability(sample, i, market, training):
    if market == 'h2h':
        return sample['values'][i]
    if i == 3:
        return sample['book_p']
    # Conditional cover/over probability estimated with ONLY earlier forecast
    # residuals. Laplace smoothing; pushes omitted from the denominator.
    threshold = sample['line']-sample['values'][i]
    residuals = [x['actual']-x['values'][i] for x in training]
    wins = sum(r > threshold+1e-9 for r in residuals)
    losses = sum(r < threshold-1e-9 for r in residuals)
    return (wins+1)/(wins+losses+2)


def lower_bound(records, comparator):
    by_day = collections.defaultdict(list)
    for x in records:
        by_day[x['day']].append(x['losses'][comparator]-x['candidate_loss'])
    blocks = list(by_day.values()); rng = random.Random(647)
    estimates = []
    for _ in range(2000):
        drawn = [rng.choice(blocks) for _ in blocks]
        estimates.append(sum(map(sum, drawn))/sum(map(len, drawn)))
    return sorted(estimates)[50]


def calibration(pairs):
    bins = [[] for _ in range(5)]
    for p, actual in pairs:
        bins[min(4, int(p*5))].append((p, actual))
    return [{'low': i/5, 'high': (i+1)/5, 'games': len(b),
        'predicted': rounded(mean(p for p, _ in b)),
        'observed': rounded(mean(y for _, y in b))} for i,b in enumerate(bins)]


def walk_forward(group, market):
    # Each date is evaluated using only grades available before UTC midnight.
    # No later grade, same-day result, or holdout outcome selects that day's weight.
    evaluations = []; probabilities = {name:[] for name in ('independent','candidate','market')}
    choices = collections.Counter(); pushes = 0
    for x in sorted(group, key=lambda x: x['cutoff']):
        training = [t for t in group if t['graded'] < x['cutoff'] and t['cutoff'] < x['cutoff']]
        if len(training) < MIN_TRAIN or len({t['day'] for t in training}) < MIN_DAYS:
            continue
        candidate = min((1,2), key=lambda i: (mean(point_loss(t,i,market) for t in training), i))
        choices[str(WEIGHTS[candidate])] += 1
        losses = [point_loss(x,i,market) for i in range(4)]
        evaluations.append(dict(day=x['day'], losses=losses, candidate_loss=losses[candidate]))
        if market != 'h2h' and abs(x['actual']-x['line']) < 1e-9:
            pushes += 1
            continue
        actual = float(x['actual'] > (0.5 if market == 'h2h' else x['line']))
        for name,i in [('independent',0),('candidate',candidate),('market',3)]:
            probabilities[name].append((probability(x,i,market,training),actual))
    result = {'available_games':len(group), 'walk_forward_games':len(evaluations),
              'walk_forward_days':len({x['day'] for x in evaluations}), 'candidate_weights':dict(choices),
              'pushes':pushes, 'status':'INSUFFICIENT_HISTORICAL_EVIDENCE'}
    if not evaluations:
        return result
    errors = {'independent':mean(x['losses'][0] for x in evaluations),
              'candidate':mean(x['candidate_loss'] for x in evaluations),
              'market':mean(x['losses'][3] for x in evaluations)}
    brier = {k:mean((p-y)**2 for p,y in v) for k,v in probabilities.items()}
    log_loss = {k:mean(-math.log(max(1e-15,p if y else 1-p)) for p,y in v) for k,v in probabilities.items()}
    result.update(metric='conditional_brier' if market=='h2h' else 'mae',
                  errors={k:rounded(v) for k,v in errors.items()},
                  conditional_brier={k:rounded(v) for k,v in brier.items()},
                  conditional_log_loss={k:rounded(v) for k,v in log_loss.items()},
                  decided_games=len(probabilities['candidate']),
                  calibration={k:calibration(v) for k,v in probabilities.items()})
    if len(evaluations)<MIN_TEST or result['walk_forward_days']<MIN_DAYS or result['decided_games']<MIN_TEST:
        return result
    bounds = {k:lower_bound(evaluations,i) for k,i in [('independent',0),('market',3)]}
    minimum = .002 if market=='h2h' else .15
    passed = all(errors[k]-errors['candidate']>=max(minimum,.03*errors[k]) and bounds[k]>0
                 and brier[k]-brier['candidate']>=max(.002,.03*brier[k]) for k in bounds)
    result.update(status='HISTORICAL_CANDIDATE_FOR_PROSPECTIVE_REVIEW' if passed else 'HISTORICAL_GATE_FAILED',
                  paired_lower_bound={k:rounded(v) for k,v in bounds.items()})
    return result


def historical_report(rows, events):
    groups, coverage = samples(rows, events)
    return {'status':'RETROSPECTIVE_RESEARCH_ONLY_NO_PROMOTION', 'coverage':coverage,
            'groups':[dict(sport=sport,cohort=cohort,model_version=version,engine_signature=signature,
                           market=market,**walk_forward(group,market))
                      for (sport,cohort,version,signature,market),group in sorted(groups.items())],
            'limits':['Frozen historical 100k forecasts only; no reconstructed current rosters or postgame inputs.',
                      'Closing prices must be recorded before tipoff; later information than model capture is possible. Historical provider timestamps do not establish when archived data became available to this app.',
                      'Cohorts overlap; do not pool. Weights chosen from prior-day grades only, no automatic promotion.',
                      'Spread and total probability estimates use earlier residuals, conditional on no push; not original simulation frequencies.',
                      'Historical results are research, not prospective deployment evidence or executable odds.']}
