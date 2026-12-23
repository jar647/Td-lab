# Betting opportunity ranking research (A/B/C)

Status: research harness built on branch `research/betting-opportunity-ranking`. No merge, no deploy, no production ranking change. The private data check and historical pull could not run in the build workspace because its environment has no `PROPLINE_API_KEY` or `GAME_CAPTURE_SERVICE_ROLE_KEY`. A read-only GitHub Actions workflow is included to run them with the repo secrets.

## Owner decisions recorded

1. **Price rule:** closing-price study on historical data, labelled `CLOSING_PRICE_RESEARCH`. ROI is at recorded closing prices. No entry-price ROI claim. Forward capture is evaluated separately as `ENTRY_PRICE_EVIDENCE` where enough data exists.
2. **Scope:** main lines only, both over and under, Hard Rock Bet only from Propline history, NBA and NFL standard player props only. Game markets are excluded.
3. **Model B inputs:** only frozen, time-stamped pregame forecasts and simulator inputs stored at that time (`data/recommendations/`, simulator tables, forward tables). No past inputs rebuilt from final data.
4. **Holdout:** chosen from date availability before viewing model outcomes. Training is before `2026-12-17T00:00:00Z`. Locked holdout is `[2026-12-17T00:00:00Z, 2026-12-22T00:00:00Z)`. It is not a historically untouched block because prior public repo outcomes were already published and inspected. The lock is in `research/betting_opportunity_holdout.json`.
5. **Propline budget:** first run is a small capped read-only probe. Scale only after it works within small request counts. No key is written to a file, log or artifact. Raw prices stay private; only aggregate results are uploaded.
6. **Test rules and scoring:** primary = top-ranked side per game for each model; secondary = positive-EV sides. C is a market/model log-odds blend fitted on training rows only and frozen for holdout. EV component is 35% with 100 points at 20% EV and 0 at EV<=0. Projection reliability (25%) and historical calibration (10%) stay 0 until an approved out-of-sample record exists. Matchup 20%, workload/role 10%. Research ranking only; player props only.

## What was built

- `scripts/betting_opportunity_backtest.py`: pure A/B/C harness.
  - Exact main-line two-sided closing-price matching by event, player, market, side and line.
  - No-vig math, push-aware expected return, verified provider grade agreement.
  - Missing prices, stale quotes, ambiguous prices and changed lines are excluded, never filled.
  - Leak-free chronological split and training-only blend fit.
  - Primary and secondary selection rules, with splits by sport, market and direction.
  - Separate forward entry-price builder and exact same-line CLV matching.
- `scripts/betting_opportunity_score.py`: pure research-only score and ranking. A lower matchup score with genuine positive EV outranks a higher matchup score with no price value. Uncalibrated labels stay false and calibration remains 0 until approved.
- `scripts/betting_opportunity_research.py`: read-only runner with `local`, `probe` and `report` modes. It never prints or writes raw prices or keys.
- `tests/test_betting_opportunity_backtest.py` and `tests/test_betting_opportunity_score.py`: 38 tests covering leakage, missing prices, pushes, line changes, no-vig math, CLV matching, splits and scoring.
- `.github/workflows/betting-opportunity-research.yml`: read-only workflow. Push to this research branch runs tests, a small probe, a safe access check, then a small report. It uploads aggregate JSON artifacts only.
- `research/betting_opportunity_holdout.json`: predeclared split and decision record.

No existing shared main-line UI, parlay, recommendation, data feed or browser-storage file was changed. PR #341 area was avoided.

## Local coverage check (no private data)

- Public frozen rows read: 28,115.
- Unique first frozen forecasts for standard supported player props: 18,664.
- Qualified frozen forecasts (eligible, review not required, score >= NBA 80 / NFL 60): 3,832.
  - NBA: 3,327; NFL: 505.
- Standard supported props present: assists, blocks, points, PRA, rebounds, steals, stocks, threes; NFL pass yards, receiving yards, receptions, rushing yards.
- Local repo has no standard player-prop closing prices. Local files contain only a few NFL anytime-TD odds snapshots, which are out of scope. Matching to private Propline history is required before any A/B/C result exists.

## What blocked the actual run

The build workspace has no private keys. The attempted local probe and report returned:

- `PROPLINE_API_KEY not set`
- `SUPABASE_SERVICE_ROLE_KEY not set`
- No matched closing-price rows. Training rows: 0. Holdout rows: 0. Forward rows: 0.

The private Supabase tables (`prop_shop_odds_history_events`, `prop_shop_odds_forward_entries`, `prop_shop_odds_forward_grades`) and the Propline history API cannot be read without the repo secrets. Therefore no A/B/C holdout result exists yet. If coverage after the real pull is below the minimums (training 30 games / 100 rows; holdout 10 games / 50 rows; forward 10 games / 50 rows), the report status will say `INSUFFICIENT_DATA...` and the next step is a forward shadow test, not a ranking change.

## How to run the workflow

The workflow is on the research branch and is read-only (`contents: read`). It uses the existing repo secrets `PROPLINE_API_KEY` and `GAME_CAPTURE_SERVICE_ROLE_KEY`. No owner key paste is needed. No secret is printed, logged or uploaded.

1. Push or open this branch in `jar647/Td-lab`: `research/betting-opportunity-ranking`. A push to this branch automatically starts the workflow.
2. Repo Actions must be enabled, and the secrets must still be valid. If the repo uses an environment or Actions approval gate, approve the run.
3. First run does: tests, small probe (1 event per sport, 3 score days, 2 store events per sport), safe access check, then a small report (2 events per sport from Propline, 30-day window, 10 store events per sport, 200 forward entries). Request estimate: probe about 6 Propline calls and report about 10 Propline calls, plus Supabase reads. No writes to Supabase.
4. Download aggregate artifacts from the run: `betting-opportunity-probe-<run_id>` and `betting-opportunity-report-<run_id>`. Only aggregate numbers are inside.
5. If the probe fails, read `PROBE_ACCESS_OK` line for safe counts and fix secret/quota access before scaling.
6. If the probe works and the report is still thin, rerun with larger limits only after checking request counts. Once the workflow is on the default branch, use Actions `Run workflow` inputs (`propline_events`, `propline_days`, `max_store_events`, `max_forward_entries`). Before then, the branch push trigger runs the small defaults. To run custom limits without touching `main`, change the defaults on the research branch and push; that re-runs the workflow with small, explicit limits.
7. If a truly untouched holdout is required, declare a new future holdout block before running the forward shadow test. The current locked block is not historically untouched.

## Next steps

1. Run the workflow probe to confirm both secrets work and historical closing props come back.
2. Run the small report and inspect coverage: matched rows, training/holdout games and forward entries.
3. If coverage passes minimums, read the locked holdout once and compare A, B and C on calibration, ROI at closing prices, splits, and separate forward entry-price CLV/ROI.
4. If coverage is thin, do not tune thresholds on the thin sample. Start a forward shadow test that freezes ranked picks before start and captures exact main-line two-sided prices.
5. Only after approved out-of-sample evidence, add the score and toggle to the UI in an isolated change. Do not touch PR #341 files before it lands or is rebased.
