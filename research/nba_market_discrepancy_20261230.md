# NBA phase 2 — cross-book coverage and market movement

Status: research only. Parent PR #385. No live model or NFL changes.
Fixed as-of: 2026-12-30 00:00 UTC (coverage audit includes all archive
events present at time of read, while movement test uses this cutoff).
No private odds, rows, credentials, or provider responses committed.

## Coverage audit (read-only, production Supabase)

| Metric | Observed |
|---|---:|
| Archived NBA events (Nov 18–Dec 30 UTC) | 254 |
| Archived closing quote records | 394,370 |
| Records with book / bookmaker / bookmaker_key identity | 0 |
| Closing main records | 43,710 |
| Non-stale closing main records | 42,684 |
| Non-stale main records with last-seen strictly before tipoff | 4 |

The archive has opening/closing price and line fields, but no book key.
No cross-book experiment can establish a consensus probability from it.
Do not infer identity for a second book or treat an alternate as another
book. The existing archive's closing-main classification also cannot
establish opening-main status (see PR #385). Most archival last-seen
timestamps equal tipoff, not a verified pre-tipoff capture. Do not relax
the strict cutoff to manufacture CLV. No new provider requests made;
historical cross-book entitlement, returned coverage and cost remain
unverified.

Reproduce inventory in the existing private database (aggregate only):
```sql
select count(*) events, min(commence_time), max(commence_time),
       sum(closing_quote_count) quotes
from public.prop_shop_odds_history_events where sport='basketball_nba';

select coalesce(q->>'bookmaker',q->>'book',q->>'bookmaker_key','(missing)') book,
       count(*) quotes, count(distinct provider_event_id) events
from public.prop_shop_odds_history_events e
cross join lateral jsonb_array_elements(e.closing) q
where sport='basketball_nba' group by 1;
```

## Movement diagnosis using recorded pregame main pairs

Run `research/nba_market_movement.sql` against the private database. It
uses actual pregame forward-entry captures, not retrospectively
classified opening mains. The decision timestamp is the latest of
recorded, forecast, board and both quote timestamps; the original
forecast timestamp alone predates the attached quotes. This is price-
movement research, not evaluation of the original forecast. Require
fresh two-sided main prices (15-minute age, 120-second side skew), strict
pre-tipoff capture, same event/player/market, unambiguous earliest
capture, and a strictly earlier observation and decision. Fixed hypothesis:
direction of a half-point or greater main line move, otherwise a
same-line no-vig probability shift of at least three percentage points.
First qualifying signal per contract; grades/closing pairs are joined
only after selection. No training or parameter search. Archive grades
must agree and be settled before cutoff. Actual ROI uses the recorded
American price (including vig); no-vig ROI is a counterfactual.

| Metric | Observed |
|---|---:|
| Eligible recorded pairs | 271 |
| Unique snapshots | 262 |
| Snapshots with prior observation | 109 |
| First movement signals | 13 across 10 games |
| Settled | 10 (5 wins, 5 losses, 0 pushes) |
| Actual-price net return per unit | -4.5468% |
| No-vig counterfactual net return per unit | +1.8722% |
| Eligible closing main pairs after decision | 0 |
| Exact-line fair-price CLV | unavailable |

The samples are sparse, non-random records originally selected by the
old engine; they are not a complete board or a representative market
test. The thresholds are research choices, not validated. No inference
of profitability, no confidence claim, no promotion. The fair-price
comparison is not an executable return. Genuine cross-book coverage and
strict closing coverage are absent. Do not substitute closing price
for a decision-time feature.

## Cross-book research implementation

`scripts/nba_market_discrepancy.py` accepts private normalized JSON with
`pairs` (Pair fields) and `results` (sport/event/player/market/tipoff/
actual/resolved). Source adapters must confirm canonical identities,
book keys, actual capture/availability timestamps, same-snapshot
two-sided main quotes and non-staleness. Never treat later historical
retrieval time as a genuine pregame receipt. The script holds unidentified
or mismatched books/contracts, ignores NFL, rejects ambiguous and stale
quotes, compares the target only against two or more distinct reference
books at the identical line, and uses median no-vig peer probabilities.
It freezes the first hypothetical discrepancy above a fixed 2% conditional
EV threshold without reading outcomes. Grades and strict pre-tipoff
closing quotes are evaluation-only; exact-line no-vig closing probability
minus offered implied probability is separate from directional line CLV.
Missing grades/CLV return null, not zero. All output is aggregate and
promotion is hard-disabled. No actual cross-book data available to validate
this implementation; synthetic tests are not evidence of an advantage.

Run `python -m unittest discover -s tests -p test_nba_market_discrepancy.py -v`
(10 tests passed locally).

## Next gate

Verify entitlement and bookmaker coverage from the provider's authorized
historical API, privately preserve book identity, exact contract and
genuine observation/availability timestamps; also capture contemporaneous
main-board snapshots prospectively with book keys and strict pre-tipoff
closing receipts. Keep access server-side/private. Before any deployment,
run a preregistered temporal holdout with sufficient independent games,
coverage reports, clustered uncertainty for actual-price ROI and exact-
line CLV, and a separate frozen prospective test. No live change.
