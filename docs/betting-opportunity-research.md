# Betting opportunity ranking research (A/B/C)

Status: research harness on branch `research/betting-opportunity-ranking`. No merge, no deploy, no production ranking change. The old locked holdout is retired for validation. Validation now uses the forward shadow test locked to start at `2026-12-24T00:00:00Z`.

## Owner decisions recorded

1. **Price rule:** closing-price study on historical data is labelled `CLOSING_PRICE_RESEARCH`. Its ROI is at recorded closing prices. Forward entry-price evidence is separate and labelled `ENTRY_PRICE_EVIDENCE`. The forward shadow test uses the actually observed pregame entry quote and reports ROI at entry price plus CLV where matched.
2. **Scope:** main lines only, both over and under, Hard Rock Bet only, NBA and NFL standard player props only. Game markets are excluded.
3. **Model B inputs:** only frozen, time-stamped pregame forecasts and simulator inputs stored at that time. No retrospective input reconstruction.
4. **Old holdout is retired for validation.** The block `[2026-12-17T00:00:00Z, 2026-12-22T00:00:00Z)` was read twice. The first capped run returned 2 rows / 2 games. The expanded store read returned 215 rows / 35 games. It can not be used as an out-of-sample test. Its numbers are descriptive only. The retirement is recorded in `research/betting_opportunity_holdout.json` and in the report status `HOLDOUT_RETIRED_DESCRIPTIVE_ONLY_FORWARD_SHADOW_REQUIRED`.
5. **Forward shadow test:** locked to start at `2026-12-24T00:00:00Z`. See below and `research/betting_opportunity_forward_shadow.json`.
6. **Propline budget:** no larger older Propline pull was run. Leave it unspent. The historical research workflow is manual dispatch only and defaults to 0 Propline events. No key is written to a file, log, commit or artifact. Raw prices stay private; only aggregate results are uploaded.
7. **Test rules and scoring:** primary = top-ranked side per game for each model; secondary = all positive-EV sides. C is a log-odds blend of A and B. The blend stays frozen at the training values: NBA weight 0.95, NFL weight 1.00. No tuning of rules, weights or inputs on shadow rows. EV component is 35% with 100 points at 20% EV and 0 at EV<=0. Projection reliability (25%) and historical calibration (10%) stay 0 until an approved out-of-sample record exists. Matchup 20%, workload/role 10%. Research ranking only; player props only.

## What exists

- `scripts/betting_opportunity_backtest.py`: pure A/B/C harness. Exact main-line two-sided matching, no-vig math, push-aware expected return, verified grades, leak-free split and training-only blend fit, primary and secondary rules, and separate forward entry-price builder with CLV matching.
- `scripts/betting_opportunity_score.py`: pure research-only score and ranking.
- `scripts/betting_opportunity_research.py`: read-only historical runner with `local`, `probe` and `report` modes. It never prints or writes raw prices or keys.
- `scripts/betting_opportunity_shadow.py`: read-only weekly forward shadow scorer. It reads the existing tables `prop_shop_odds_forward_entries`, `prop_shop_odds_forward_grades`, and `prop_shop_odds_history_events`. It writes no Supabase rows.
- `.github/workflows/betting-opportunity-research.yml`: manual historical research workflow. Default Propline pull is 0 events.
- `.github/workflows/betting-opportunity-shadow.yml`: read-only shadow workflow. It runs tests, scores settled rows and uploads only the aggregate JSON artifact. It can be rerun by `workflow_dispatch` (`report` or `dry_run`) each week. After merge to the default branch, a weekly Tuesday schedule also runs it.
- `research/betting_opportunity_holdout.json`: retired historical split record.
- `research/betting_opportunity_forward_shadow.json`: forward shadow lock and frozen settings.

## Old holdout: descriptive only

The old block `[2026-12-17, 2026-12-22)` was read twice and is not an out-of-sample test.

First run `51362926408` (capped store read): 13 matched closing rows / 7 games total; 2 rows / 2 games in the block; 0 training rows.

Second run `51365908429` (expanded store read): 494 matched closing rows / 90 games total; 268 training rows / 50 training games; 215 rows / 35 games in the old block. Training matched kickoffs from `2026-12-08 01:15` to `2026-12-16 04:00`. Training rows were 236 NBA / 32 NFL. The old block now has 211 NBA / 4 NFL rows.

Descriptive training results from that run (primary rule, n=50 selections / 50 games; not a promotion claim):

| Model | Brier | Log loss | Primary record | ROI at closing, n=50 |
|---|---:|---:|---:|---:|
| A | 0.2400 | 0.6728 | 29–21 | +2.59% |
| B | 0.2560 | 0.7065 | 28–22 | +4.44% |
| C | 0.2401 | 0.6729 | 28–22 | +3.44% |

Old-block numbers from the same run are descriptive only: A +6.99% (21–14, 35 selections), B -24.90% (14–21), C -9.05% (17–18); Brier A 0.2362, B 0.2502, C 0.2362. Do not use these as out-of-sample confirmation.

Closing-price rows have no entry quote, so CLV is unavailable there. Forward entry-price evidence in the same run was 102 rows / 24 games, with 79 CLV matches and only 8 entry no-vig matches. A and C scored only 8 rows / 5 games. That sample is too thin to judge the models.

## Forward shadow test

- **Lock start:** `2026-12-24T00:00:00Z`.
- **Window rule:** NBA and NFL main-line Hard Rock standard player props with entry tipoff at or after the start and a verified settled grade with `resolved_at` at or after the start. Game markets and non-main lines are excluded.
- **Source tables:** `prop_shop_odds_forward_entries` for entry-time own and opposite quote plus frozen model B probability; `prop_shop_odds_forward_grades` for verified settlement; `prop_shop_odds_history_events` for closing quotes used only for CLV.
- **Existing capture and grading:** the existing private forward workflows already capture entry quotes (both sides when observed within 2 minutes) and settle games into the grade table. No change to capture, grading, row caps, retention or data is needed for the scorer. No Supabase writes are done by the shadow scorer.
- **Entry-time snapshot:** model A probability is the entry-time no-vig from the own and opposite entry prices. Model B is the stored frozen model probability. Model C is the frozen log-odds blend with NBA 0.95 and NFL 1.00. These probabilities and EV picks come only from immutable entry fields. Closing quotes and grades are used only after picks are fixed, for CLV and outcomes. If a row has no valid opposite entry quote, it is not scored for A or C; the scorer reports it as missing entry no-vig and uses the same common rows for A, B and C.
- **Models scored on the same rows:** A, B and C each get Brier, log loss, win/loss record, ROI at entry price, and CLV where matched. The same primary top-ranked-side-per-game rule and positive-EV secondary rule are used.
- **Minimums:** 10 games / 50 rows to say anything; 30+ games / 100+ rows preferred. Separate targets are at least 10 NFL rows and 10 under-side rows. If coverage is thin, the report states the exact gap and does not show model results.
- **No tuning:** rules, weights and inputs stay frozen. No edge claim is made from small samples. No promotion or UI change.

## How to rerun the weekly shadow score

Push to `research/betting-opportunity-ranking`, or run the `Betting opportunity forward shadow score (read-only)` workflow with `workflow_dispatch`:

- `mode: report` for the weekly score.
- `mode: dry_run` to check table access and lock configuration only.

The workflow uses only the read secret `GAME_CAPTURE_SERVICE_ROLE_KEY` (stored as `SUPABASE_SERVICE_ROLE_KEY` in the job). It makes no Propline calls. It uploads one aggregate artifact named `betting-opportunity-shadow-<run_id>`. The artifact has no raw prices or keys.

For the first weekly score, wait for entries with tipoff after `2026-12-24T00:00:00Z` to settle and get verified grades. Then run the workflow in `report` mode. The report starts as `SHADOW_WAITING_FOR_SETTLED_ROWS`, moves to `INSUFFICIENT_SHADOW_COVERAGE` while below 10 games / 50 common rows, and only shows model results after the minimum is met. The first useful score needs enough NBA and NFL rows, both over and under sides, and valid opposite entry quotes so A and C can be scored on the same rows as B.

## Next steps

1. Let the existing forward capture and grading fill rows from `2026-12-24T00:00:00Z` onward. Do not spend the larger older Propline pull.
2. Run the shadow workflow weekly in `report` mode and keep the aggregate artifacts.
3. Check the coverage gaps each week: total games and rows, NBA and NFL split, over and under split, entry no-vig availability and CLV matches.
4. Only after the minimums are met and reviewed, decide whether an out-of-sample record exists. Do not tune on shadow rows and do not promote a model from thin samples.
5. Only after approved out-of-sample evidence, consider a separate UI change. Do not touch PR #341 files before it lands or is rebased.
