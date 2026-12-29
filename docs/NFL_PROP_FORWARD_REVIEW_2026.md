# NFL prop model v2: forward research review

Review date: 2026-12-29. Data: `data/forward/prop_probability_performance.json` on `main` (commit `a933b954`).
Model: `opportunity-2024-trained-eligible-fullseason-v2`.

## Decision

- **Sample requirement met:** 8 graded weeks, 10,443 graded rows, and 1,303 distinct player-games. The rule needs 8 weeks, 500 rows, 150 player-games, and at least 40 rows in each market.
- **Calibration is modestly better than the baseline in all four markets.** The model is close to reliable, but slightly overconfident at high probabilities.
- **Status stays `RESEARCH_ONLY_NOT_BET_READY`.** This review does not approve betting and does not change any frozen forecast, model weight, or UI label.
- The improvement is small. One market (rushing yards) is not clearly above noise. Real-line, odds, and joint-ticket checks are still missing.

## Sample

- Weeks 9 to 16 of the 2026 season, one season only.
- 119 final games with snap-verified outcomes. 16 current-version snapshots are still waiting for final games.
- 10,443 current-model rows are graded. 2,974 player-games had no offensive snaps and stay ungraded.
- Rows share player-games across thresholds, so they are dependent. The uncertainty below uses a cluster check by player-game.

## Results by market

Lower Brier and log loss are better. Baseline is the frozen all-prior hit-rate estimate. ECE is expected calibration error (lower is better). Slope is a post-hoc logistic fit of actual hits on the model log-odds; 1.00 means no recalibration is needed.

| Market | Rows | Player-games | Brier (model) | Brier (baseline) | Brier gain | Cluster z | Log loss (model / baseline) | ECE | Slope | Weeks better than baseline |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Passing yards (PASS) | 676 | 169 | 0.189409 | 0.192323 | 0.00291 | 2.80 | 0.563696 / 0.570831 | 0.0319 | 0.93 | 7 of 8 |
| Rushing yards (RUSH) | 1,320 | 330 | 0.158670 | 0.161644 | 0.00297 | 1.68 | 0.487952 / 0.492832 | 0.0193 | 0.96 | 6 of 8 |
| Receiving yards (REC) | 3,632 | 908 | 0.144558 | 0.146985 | 0.00243 | 2.50 | 0.449371 / 0.455586 | 0.0329 | 1.06 | 6 of 8 |
| Receptions (CATCH) | 4,815 | 963 | 0.184531 | 0.186568 | 0.00204 | 2.59 | 0.551615 / 0.556496 | 0.0194 | 0.88 | 7 of 8 |

## What the calibration shows

- **Small but consistent improvement.** Brier score falls by 0.0020 to 0.0030, about 1.1% to 1.8% relative to the baseline. The model beats the baseline in at least 6 of 8 weeks in every market.
- **Passing and rushing gains are the largest, but passing has the smallest sample.** The rushing gain is about 1.7 standard errors above zero, so it is not clearly separated from noise.
- **Reliability is close overall.** ECE is 1.9% to 3.3%. Low- and middle-probability bins are close to their predicted rates.
- **The model is slightly too confident at the top.** In the 80–100% band, predicted averages of 86.5%–87.8% met actual hit rates of 82.1%–86.2%. Passing yards and receptions show the largest gap (about 5 points).
- **Receptions are mildly overconfident at the top.** Their fitted slope is 0.88, and the 80–100% band predicted 86.5% and observed 82.8%.
- **Receiving yards are close to unbiased overall** (slope 1.06), but the 0–20% band predicted 11.3% and observed 7.5%.

## Limits of this review

- Fixed hypothetical thresholds, not sportsbook lines. There is no vig, price, or expected-value check.
- Multiple thresholds per player-game are dependent. Effective sample size is closer to the player-game counts than the row counts.
- Only 8 weeks from one season. No second season or playoff check.
- No official game-day inactive data. Snapshot rows that never played are skipped, not scored as misses.
- This review used the same rolling report that the app displays. It is a first review, not an independent final holdout.

## Next step

1. **Keep the current version frozen.** No weight or threshold changes. Let weeks 17–18 and the rest of the season grade on the same version.
2. **Run a separate market-level release-gate review.** For each market, set a predeclared rule before looking at the next weeks: minimum sample, calibration tolerance, and a positive lower bound on the Brier gain. This report does not open a gate.
3. **Require real quoted lines and odds checks before any betting claim.** The Hard Rock main-line shadow test (started 2026-12-24) must reach its minimums and show entry-price results. Joint ticket and sportsbook pricing remain unverified.
4. **Keep `bet_ready: false` and the UI research label unchanged** until an independent approval step. No automatic promotion.
