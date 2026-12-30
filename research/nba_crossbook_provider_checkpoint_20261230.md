# NBA cross-book data checkpoint — 2026-12-30

Research only, stacked PR #386 (parent #385). No model promotion or NFL changes.
Provider: PropLine, authenticated using existing private GitHub secret.
Historical collector `scripts/propline_history.py` explicitly uses Hard Rock
and discards all other book keys; the old archive cannot recover other
book identities from its stored rows.

## Authenticated coverage probe
- GitHub Actions run: https://github.com/jar647/Td-lab/actions/runs/52777323718
- 5 requests, 3 recent final games, 3 markets (PTS/REB/AST), last 3 pregame hours.
- Reported prop coverage starts:
  - Hard Rock 2026-10-20 (563 events reported across history)
  - DraftKings 2026-04-22 (587)
  - FanDuel 2026-04-20 (639)
  - BetMGM 2026-05-09 (560)
  - Pinnacle 2026-10-20 (606)
- All 5 books returned non-redacted historical ticks on all 3 sampled games.
- Target plus at least two distinct books on same named player/market/line
  sometime within each three-hour window: 20, 44, 45 contracts (109 total).
  This is coverage, not synchronized prices across books.
- Explicit snapshot main flag: none. Provider documentation
  (https://prop-line.com/docs, historical odds section) says history row
  classification applies to current outcomes. Never attach that classification
  to old ticks or treat retrospective availability as pregame execution.
- Eight local and eight workflow probe tests passed. No raw data exported.

## Authenticated one-shot private forward capture
- Migration 20261230151212_prop_shop_nba_crossbook_pairs_private applied.
- Supabase verified RLS enabled, no client policies, no anon/authenticated
  SELECT or INSERT, service_role SELECT/INSERT only (no UPDATE/DELETE).
- GitHub Actions run: https://github.com/jar647/Td-lab/actions/runs/52778069918
- One provider request; strict current main designation, exact player ID,
  event/market/line, two fresh observed sides, <=120s side time skew,
  pregame receipt, no alternate lines, atomic single insert. Three markets,
  five books, games starting within next 24 hours, minimum 2 minutes to tip.
- 932 pairs saved: HR 208, DK 208, FD 200, MGM 165, Pinnacle 151.
- 6 events; 191 HR/player/market/line contracts with >=2 peer books in this
  single receipt (each pair separately fresh and synchronized within tolerance).
- Direct database aggregate confirmed 932 pairs, 1 receipt, 6 events,
  5 books; zero rows stored at or after tipoff. Private server role only.
- 15 workflow tests passed; 10 prior discrepancy tests passed locally.
- No schedules enabled yet. No data is public, no model or UI consumes
  these records, and no results/returns/CLV are available for this receipt.
  A later evaluation must use greatest(captured_at,stored_at) as availability
  and retain a distinct pregame closing receipt for CLV.

## Next gate
Plan a quota- and storage-bounded prospective cadence, with a near-tipoff
closing capture, private grade joins by canonical player and event ID,
and frozen analysis/holdout definitions. Pilot captures are independent
of live selections. No model promotion until forward outcome, CLV,
after-vig return and clustered uncertainty gates are met.
