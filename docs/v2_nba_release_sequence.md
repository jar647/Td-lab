# V2 NBA recovery and release sequence (manual, research only)

Do not schedule or dispatch additional odds requests, change billing, or
deploy production from this document. NFL and existing core capture remain
unchanged. Calendar reset is not a successful REST request. All checks are
fail-closed; zero qualifying plays is an acceptable result.

## Recovery order

1. Wait for evidence that Supabase restriction is lifted (Jan 2, 2027 billing
   boundary was the account indication, not an exact guaranteed recovery
   time). Confirm the matching V2 commit passed both jobs of V2 pricing tests.
   Do not use a previous commit's tests as approval.
2. Use the existing one-shot REST request mechanism in
   `docs/v2_nba_private_binding_rollout.md` for one metadata-only REST probe,
   following its exact request-only commit and expiry rules. No retries on
   HTTP 402. Management SQL availability is not REST recovery.
3. After a successful, recent REST proof, review and apply the **two**
   isolated, tested NBA schemas only through an authorized Supabase migration:
   `docs/v2_nba_private_receipt_schema.sql` (aligned draws) and
   `scripts/v2_nba_expanded_capture_draft.sql` (expanded odds pairs).
   Both are drafts, not automatically executed migrations. Check existing
   schema first and stop on any conflict. No synthetic insert in hosted data.
4. Run the metadata-only catalog queries
   `scripts/v2_nba_aligned_receipt_preflight.sql` and
   `scripts/v2_nba_expanded_capture_preflight.sql`. Both must verify. From
   the trusted private environment, use `PrivateTableProbe` in
   `scripts/v2_nba_release_readiness.py` with the recent recovery proof
   and both schema results. It reads at most one non-quote identifier per
   table, stops on a failed read, never writes, and does not output IDs.
   This is separate from the existing spread-binding table probe.
5. Let the **existing** refresh schedule resume. Read the aggregate-only
   `scripts/v2_nba_release_metadata.sql`; require a recent NBA manifest and
   current shared quota above reserve with no active cooldown. Expired quota,
   stale board or missing values are a hold, not a reason to force extra pulls.
   Use `readiness()` with authenticated CI run/job metadata, the current REST
   proof, both schema flags, the table-probe result and quota metadata. This
   can authorize readiness for a supplied-snapshot private pilot only.
6. The regular Hard Rock-only manifest and historical closing archive do
   **not** contain expanded peer-book snapshots. The scheduled cross-book
   capture currently requests only P/R/A. A separate, deliberately
   authorized expanded-market source is needed; prefer replacing an existing
   NBA capture slot, never adding polling or silently widening provider cost.
   Before requesting broader market parameters, confirm provider entitlement
   and quota accounting. The disabled-by-default replacement in
   `scripts/v2_nba_expanded_slot.py` can be explicitly injected into
   `capture_due_slot`/the existing forward runner from a trusted private
   environment. It requires fresh readiness evidence and exact query
   entitlement, with verified one-unit cost for both the old and expanded
   request. It requests all eleven prop markets across the existing books,
   once, using the existing writer lease and no retries. Game-market requests
   are not widened by this step. A mismatch in returned quota accounting or
   failed expanded receipt leaves the legacy core archive intact and holds
   further provider work in that run. No scheduled invocation, entitlement
   confirmation or production activation has been made.
7. For a wholly pregame authentic raw snapshot, use the existing verified
   player crosswalk and publish aligned draws before odds observation.
   For a supplied snapshot use `run_expanded_pilot` with one authorized expanded
   storage attempt. For a verified replacement slot use its private
   `verified_snapshot()` handoff and existing archive binding; never publish
   the same capture twice. Require verified scope and no AI requests by default.
   Compare cross-book coverage, hold missing peer books, invalid settlement,
   identity/chronology mismatch, unverified combined quotes or missing
   aligned evidence. Only aggregate counts may leave the private boundary.
8. Validate actual signed-in V2 behavior and separate predictive calibration,
   forward results/CLV, and promotion gates; never call successful storage
   proof a validated betting edge.

Resume from the first held check. A successful disposable SQL test proves the
draft behavior, not that hosted tables are deployed. A successful private
pilot is not a production release or proof of profitability.
