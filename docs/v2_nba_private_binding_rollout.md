# V2 private NBA spread-binding rollout

Development only. The production forward-market table, NFL, provider quota and
betting decisions are outside this migration.

1. After the expected Supabase reset, run a **single** server-only REST metadata
   probe: `python -m scripts.v2_nba_binding_readiness`. Do not retry a 402 or
   make new odds requests; investigate access if it remains unavailable.
   Use the dedicated secret-backed GitHub Actions workflow
   `v2-nba-live-rest-probe.yml` on `prop-shop-v2`. To deliberately request
   a probe, commit **only** `.github/v2-nba-rest-probe-request.json` with
   `schema: "nba-rest-probe-request-v1"`, a unique 32-character lowercase
   hex `request_id`, `mode: "metadata"`, and UTC ISO timestamps
   `issued_at` and `expires_at` (both ending in Z, at most 30 minutes apart).
   A code push, other branch, expired request or workflow rerun cannot enable
   the live job. No secret is supplied to the offline gate. The transport
   only accepts the two read-only paths and rejects redirects.
   Do not create a second request merely because the first returns 402.
2. Review the isolated SQL test and proposed schema. Check the existing catalog
   with `scripts/sql/v2_nba_binding_readiness.sql`. `SCHEMA_MISSING` is expected
   before deployment. Use the approved Supabase migration workflow to apply
   the reviewed schema exactly once, only after access has returned.
3. Run the read-only catalog query again. It must return
   `READY_FOR_PRIVATE_REST_PROBE` and the pinned PostgreSQL 17 reference.
   Any mismatch or permission failure blocks persistence. Do not bless a new
   fingerprint merely because a live schema differs; compare the catalog and
   reviewed definition and repeat isolated tests.
4. Run `python -m scripts.v2_nba_binding_readiness --research-table` from the
   existing secret-backed server environment. This reads at most one
   non-quote identifier; output contains aggregate readiness only. Use the
   same one-shot request mechanism with `mode: "research_table"` only
   after step 3 succeeds. Confirm the
   fresh NBA board separately from access. No real quote rows are created
   by readiness checks.
5. On the next wholly pregame prospective receipt, first call
   `python -m scripts.v2_nba_board_binding RECEIPT.json` read-only. Require
   fresh exact paired market evidence. Only then explicitly enable
   `--persist-validated` while still before tipoff. No synthetic inserts
   into the live table, no production ledger writes, and no price-bearing
   artifacts or logs. A conflicting existing record remains unchanged.
6. Reconcile inserted and identical counts, and hold if acknowledgment is
   uncertain or conflicts occur. Run `python -m scripts.v2_nba_binding_reconcile RECEIPT.json`
   once from the secret-backed server environment. Only exact forecast IDs are
   queried; canonical timestamp/number evidence, receipt and distribution
   digests and actual server pregame storage time must reconcile. Missing or
   invalid rows remain held. This checksum is a storage integrity check,
   not a sportsbook settlement verification. Grade the independent frozen forecasts
   against actual finals; settlement-equivalence and calibration remain
   separate validation gates. Nothing auto-promotes.

Test evidence expires according to the GitHub artifact policy. Preserve only
the verified public forecast receipts and aggregate reports in public research
artifacts; quote evidence belongs exclusively in the new restricted database.

## Aggregate coverage of NBA main game markets

After REST access and a fresh finalized board have been verified, the same read-only
binding command accepts `--game-market-coverage`. It checks spreads, moneyline
(`h2h`) and totals independently, using one board read sequence and exact paired
main quotes after the forecast freeze and before tipoff. Its public output contains
only per-market reconciled counts, no odds, selections, or quote identifiers. The
optional workflow flag selects this mode instead of the existing spread-only mode;
it does not make an extra board read. This audit does not persist moneyline or total
bindings, prove settlement equivalence, or permit model promotion. Do not run it while
REST remains restricted. The spread persistence and NFL paths are unchanged.

## REST outage recovery (V2 only)

The board-binding workflow checks the latest **executed** REST probe before reading
private data. The proof must be a successful first-attempt push on the same repository
and V2 branch with a successful metadata or research-table probe step, completed
within 15 minutes. A pending, failed, stale, missing or malformed proof holds the
private step. A successful offline-only skipped live job is not a recovery proof.
Ordinary code pushes and workflow reruns never read the private board. The gate
queries GitHub Actions metadata only, with no service role or provider key.

A 402 is a provider access restriction, not evidence of a bad forecast or a stale
simulation. On 2027-01-01, read-only diagnostics found the shared primary Python
refresh loop and the pg_cron odds-backup edge scheduler repeatedly receiving 402.
Both are shared with NFL; do not change their schedules as part of the NBA-only
rollout. The account-specific restriction cause and reset time still require the
organization Usage/Billing dashboard. A recovery probe should be deliberately
requested only after there is new evidence the restriction has lifted. Do not
purchase a plan upgrade or issue extra provider calls to test this gate.

The explicit `dashboard_tables` request mode is separate from the spread-only
research-table probe. After all three hosted V2 catalog preflights pass and
recovery is confirmed, it performs a bounded metadata read and two bounded
identifier reads from the expanded and aligned receipt tables, stopping on
any failure. No odds, storage writes or private identifiers in logs.
