# Player-prop historical baseline checkpoint — December 30, 2026

**Read-only retrospective diagnostic. No live scoring changes, no promotion, no wager recommendations.**

## Confirmed inventory

Production historical archive: 254 NBA events (November 18–December 30) and 90 NFL events (November 20–December 29), both with closing/settlement records. 611,675 raw quote records and 772,883 raw outcome records include alternates, repeated outcomes and game markets; these are not independent training examples. Numeric over/under settlement consistency: 349,742 NBA and 224,464 NFL grade records checked, zero disagreements with recorded actuals.

The existing collector lists scores using `days_from=30` and prioritizes already-targeted games. This is not full-season coverage and its archive is offer-conditioned. The existing frozen-forecast and forward-shadow comparators remain separate. The legacy model cannot truthfully be reconstructed from later season summaries.

## New reproducible procedure

1. Run `research/prop_archive_opening_extract.sql` privately for each sport and week from November 16 to December 30 (UTC). It deduplicates actuals by game/player name/market, rejects conflicting actuals, and matches unique opposite opening prices at exactly the same threshold and within 120 seconds, with timestamps strictly before kickoff. Missing pairs remain usable as prior actuals.
2. Independently estimate the conditional over probability using all available prior resolved appearances (NBA minimum five, NFL minimum three; fixed Jeffreys smoothing). These are archive-to-date samples, **not full-season averages**. No current-game result or later settlement becomes a feature.
3. Compare against the normalized two-sided Hard Rock opening price. Fit a blend from a fixed weight grid on earlier settled predictions only, with minimum 50 decisive rows / ten games and game-balanced training Brier. Score on the same eligible decisive rows. Separate pushes from conditional probability scoring.
4. Run `python scripts/prop_archive_walk_forward.py PRIVATE/archive.jsonl --test-from 2026-12-14T00:00:00Z --as-of 2026-12-30T00:00:00Z`. Run `python -m unittest discover -s tests -p test_prop_archive_walk_forward.py -v`.
   
Opening prices are attached to records classified main at *closing*, not necessarily proven main at opening; both prices within two minutes do not prove simultaneous executable offers. The archive is retrospectively selected; this is not a blind locked holdout. No executable ROI claims are calculated; model Brier comparisons are retrospective diagnostics only. The closing timestamps inspected in the initial sample can equal kickoff, so the stricter pregame comparator uses opening prices. Provider names are not canonical player IDs. No private row-level prices, identities or exports belong in the public repository.

## Initial results

As-of cutoff excludes December 30 games. 22,554 distinct actual player/game/market observations; 22,108 paired opening records (before minimum-history requirements).

| Sport | Comparable decisive rows | Distinct games | Hard Rock no-vig Brier | Independent prior-history Brier | Expanding blend Brier |
|---|---:|---:|---:|---:|---:|
| NBA | 7,226 | 112 | 0.245735 | 0.265312 | 0.245735 |
| NFL | 857 | 32 | 0.245710 | 0.271119 | 0.248815 |

Lower Brier is better. NBA blend weight was 100% market for all test rows; NFL held weights 50% or 75% market and still underperformed market overall. The independent historical mean/probability baseline is not a demonstrated improvement. No thresholds or live probabilities changed.

## Next development checkpoint

- Verify earlier provider coverage and reconstruct full-season per-player game logs with stable IDs, including every actual appearance, roster/team at kickoff, minutes/snaps, targets/usage, and opponent context. Use as-of-game sources, never today's season aggregate as a historical feature. Join injury/availability snapshots only where timestamped; explicitly report unavailable fields.
- Use the frozen real-time model as the fourth comparator where identical player/game/market/side/line and decision timestamp exist. Do not compare an opening benchmark to a forecast made hours later.
- Fit and ablate opponent/role/pace features in an expanding chronological test; freeze challengers before additional forward validation. Report per-market coverage and game-clustered uncertainty; reject changes that do not improve on the market baseline without cherry-picking.
- Retain private odds source and continue the existing forward-shadow system. Do not promote any archive-only result.

## Full-season NBA comparison (same session)

Checked-in official box-score feed contains 491 final regular-season games (482 after a conservative as-of/12-hour buffer); 10,585 positive-minute appearances. The NFL current matchup feed contains 466 stable player IDs with all-teams verified appearance history from Weeks 1–16 (240 distinct historical game IDs). NFL logs do not expose individual kickoff timestamps, so they are not yet used in the decision-time backtest.

`python -m scripts.prop_nba_season_baseline PRIVATE/archive.jsonl data/nba_games.json`

The NBA season model uses only prior regular-season appearances whose conservative kickoff + 12-hour availability precedes the first opening quote. It rejects duplicate game/player rows and ambiguous normalized names; DNP/zero-minute appearances and missing values do not become zero-filled samples. The snapshot reflects retrospective official box scores, not immutable point-in-time imports.

| Common decisive test rows | Games | Archive-only Brier | Season-to-date Brier | Hard Rock no-vig Brier |
|---:|---:|---:|---:|---:|
| 7,206 | 112 | 0.265111 | 0.256479 | 0.245716 |

Average past appearances on the same rows increased from 10.26 to 24.93. Full-season history reduced the independent model's Brier error by approximately 3.3% relative to archive-only history. It also expanded the supported test cohort to 8,442 rows, but **still did not beat the sportsbook**. No promotion. Next compare full-season context models and resolve NFL kickoff mapping before treating NFL season totals as historical features. Eleven local research tests passed.

Source snapshot blob IDs (for provenance): NBA games `ffdb37eb99eed6f28786ec37fad79a84b22d74e0`; NFL matchup feed `0ba68dadd61ead3e9657aa98bc3163ce5fb1040a`. The private database export remains excluded from source control.
