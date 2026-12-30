# NBA-only market-first research — December 30, 2026

**Scope:** NBA player prop market research. NFL production and scoring are unchanged. No live NBA model promotion.

## Question

Does information available before a game add predictive value to the Hard Rock price? A good matchup or high player average is not evidence of an edge on its own.

## Reproduction

1. Use the private `research/prop_archive_opening_extract.sql` export for NBA only, November 16 to December 30 UTC, with the as-of cutoff December 30. Store the file privately.
2. Privately export event metadata using:
   ```sql
   select provider_event_id, extract(epoch from commence_time)::bigint as kickoff, home, away
   from public.prop_shop_odds_history_events
   where sport='basketball_nba' and commence_time < '2026-12-30T00:00:00Z'
   order by commence_time;
   ```
   Save as a JSON array of rows.
3. Run `python -m scripts.prop_nba_market_residual PRIVATE/archive.jsonl data/nba_games.json PRIVATE/events.json`.
4. Run `python -m unittest discover -s tests -p 'test_prop_nba_market_residual.py' -v`.

Box-score source blob: `ffdb37eb99eed6f28786ec37fad79a84b22d74e0`. Private data remains out of the public repository.

## Models and decision-time constraints

- Hard Rock normalized two-sided opening probability.
- Full-season player history, independent of price.
- Market calibration: fixed ridge logistic residual with intercept and market logit.
- Market + full-season player history residual.
- Market + full-season history + workload shift + broad positional defense + rest.

All historical features use the UTC-day boundary before the first opening price and a 12-hour conservative box-score availability proxy. The prior verified player team must be in the upcoming fixture. Prior player position (G/F/C), not the current game's realized position, determines the opponent's prior per-position-minute allowed rate. The defense ratio is shrunk toward the league reference; recent minutes is a workload feature, not a replacement for full-season player history. For each market/day, use only predictions with recorded outcomes and historical availability before the day cutoff, at least 100 decisions and 20 distinct games; fixed regularization and no tuning on the reported test. Cluster training and paired uncertainty by game.

Historical injuries, detailed tracking usage, and true point-in-time imports are not available in this test. The opening pair originates from rows classified main at closing, not verified opening-main status or simultaneous executable prices. Results are retrospective and do not establish ROI.

## Results

18,995 paired NBA archive observations available; 8,424 common decisive test rows across 112 games from the December 14 cutoff. 482 completed official regular-season games before the as-of proxy cutoff.

| Model | Row Brier | Game-balanced Brier | Log loss |
|---|---:|---:|---:|
| Hard Rock no-vig | 0.245498 | 0.245486 | 0.684112 |
| Full-season independent | 0.256769 | 0.257407 | 0.711121 |
| Market calibrated | 0.245330 | 0.245311 | 0.683776 |
| Market plus season | 0.245381 | 0.245374 | 0.683883 |
| Market plus season/workload/defense/rest | 0.245467 | 0.245452 | 0.684058 |

Game-clustered paired bootstrap of context-minus-market Brier: -0.000034, 95% interval [-0.000421, +0.000347]. Season residual-minus-market: -0.000112, interval [-0.000402, +0.000183]. Lower Brier is better. Both intervals cross zero. The context model did not improve over market calibration alone. No edge or promotion established. Market calibration is only a diagnostic, not a discovered wagering advantage.

## Continue

1. Match immutable pregame lineup/injury and player role snapshots where available; do not reconstruct them from final box scores.
2. Test changes in usage/opportunity, team pace and opponent-adjusted positional defense separately against the market-calibration baseline. Fit solely on earlier settled games.
3. Require a separate frozen forward test with contemporaneous exact Hard Rock main line and opposite quote, outcome calibration, price/closing comparison and game-clustered uncertainty before changing any live model. Do not force qualifying plays.
