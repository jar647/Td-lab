# Historical game market learning

The private historical capture job already stores PropLine Hard Rock opening and
closing data in a service-only database. The Hobby plan's documented historical
odds horizon is 30 days (game scores extend further). The existing overnight
capture uses a bounded shared writer lease and quota reserve. Its scheduled
backfill cap increases from 12 to 16 events per sport, preserving the existing
oldest-event reserve and forecast-target prioritization. No provider requests
are added to the historical evaluator.

The private game benchmark now also emits PRIVATE_HISTORICAL_GAME_LEARNING
after scoring the existing observational benchmark. Only aggregate diagnostics
leave the database. It runs after the historical capture and in the daily game
benchmark workflow.

- Match genuine immutable 100,000-draw forecasts to unique completed fixtures.
  Reject ambiguous fixtures, alternate/incomplete/stale quotes, and observations
  at or after kickoff. No current team ratings, current injuries, closing lines
  masquerading as early prices, or postgame inputs are used to reconstruct an
  independent forecast. A game without a qualifying frozen forecast is not a
  historical production-engine replay.
- Keep scheduled, interactive and candidate cohorts and engine versions
  separate. Cohorts can include the same physical game; never sum them as
  independent evidence.
- On each UTC game day, choose a 25% or 50% blend using only grades available
  before that day (at least 40 games across 10 days). Evaluate independent,
  blend and market-only values on the same subsequent games.
- Measure spread and total MAE and conditional probability Brier scores.
  Spread/total probabilities are prior residual estimates, not original 100k
  draw probabilities; pushes are excluded from binary calibration. Moneyline
  uses conditional-on-no-tie probabilities and no-vig closing prices.
- Require 40 evaluated games over 10 days, positive slate-block lower
  confidence bounds against both baselines, and minimum 3% paired improvement
  in point loss and Brier. Output historical research readiness only.
- The existing prospective gate remains the release gate. Historical closing
  quotes may reflect later pregame information than a frozen forecast and
  cannot prove executable prices or live profitability. No automatic changes
  to production ratings, simulator outputs, props or parlays.

Remaining: historical games without genuine frozen model inputs cannot be
replayed faithfully using this pipeline. A separately labeled score-only
historical baseline or versioned historical roster/availability sources would
be required for those games. Full line-movement snapshots at matching forecast
timestamps are a separate data acquisition task; this evaluator uses archived
closing pairs. The aggregate workflow must run successfully before coverage
or accuracy claims can be made.
