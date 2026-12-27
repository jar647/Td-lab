# Historical calibration research

Status: read-only research, separate from the live forward calibration test.

`scripts/historical_walk_forward.py` evaluates frozen local pregame player-prop
forecasts by stored outcomes. It labels the output
`HISTORICAL_RESEARCH_ONLY_NOT_LIVE_FORWARD` and never promotes a model or
changes the live pass rule.

## Rules kept unchanged

- Live rule: 30 training games, 10 test games, 200 training graded picks,
  100 test graded picks, and at least 10 training games per probability bin.
- `calibration_holdout` still sets `promote: False`.
- Live forward entries, automatic shadow capture, quotas and filters are not
  changed.

## No-future rule

Local frozen outcome files are batch-updated and do not store a reliable game
finish time. A conservative deterministic settlement time, `startsAt + 12h`,
orders games and requires training rows to settle before the first test
forecast is captured. No forecast is invented, recreated or selected by
outcome. Historical rows with no verified pregame entry price have no ROI
claim; they are calibration diagnostics only.

## What exists already

- NBA daily learning: 37,734 graded projection rows over 54 game days, with
  daily walk-forward bias challengers. This is MAE research, not probability
  calibration.
- NFL TD probability model: 6 training weeks (2,537 players), 2 held-out
  weeks (934 players), holdout Brier 0.12226 versus baseline 0.12764, built
  from eligible frozen pregame weekly snapshots.
- NFL weekly history: 10 snapshot weeks, 9 graded, 8 eligible.
- NFL prior-week walk-forward EPA comparison: 446 matched games, 2024-2026.
- Game simulator learning: frozen pregame game forecasts and grades, with
  historical replay kept separate from prospective approval counts.

## Clustering note

Several prop picks share one game. Raw pick counts therefore overstate
independent evidence. The report prints per-model picks per game, an
intra-game correlation estimate and effective rows. The game count and
game-balanced Brier remain the primary sample-size controls.
