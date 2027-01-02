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
3. After a successful, recent REST proof, review and apply the **three**
   isolated, tested NBA schemas only through an authorized Supabase migration:
   `docs/v2_nba_private_receipt_schema.sql` (aligned draws),
   `scripts/v2_nba_expanded_capture_draft.sql` (expanded odds pairs), and
   `docs/v2_nba_private_research_feed_draft.sql` (owner-scoped dashboard).
   These are drafts, not automatically executed migrations. Check existing
   schema first and stop on any conflict. No synthetic insert in hosted data.
4. Run the metadata-only catalog queries
   `scripts/v2_nba_aligned_receipt_preflight.sql` and
   `scripts/v2_nba_expanded_capture_preflight.sql`, and
   `scripts/v2_nba_private_research_preflight.sql`. All three must verify
   for the full dashboard pilot. From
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
   Before requesting the complete fourteen-market parameters, confirm provider entitlement
   and quota accounting. The disabled-by-default replacement in
   `scripts/v2_nba_expanded_slot.py` can be explicitly injected into
   `capture_due_slot`/the existing forward runner from a trusted private
   environment. It requires fresh readiness evidence and exact query
   entitlement, with verified one-unit cost for both the old and expanded
   request. It requests all eleven prop markets and three full-game markets across the existing books,
   once, using the existing writer lease and no retries. The documented
   `line_type=main` response filter reduces provider transfer; local main,
   identity and timestamp checks remain mandatory. The three game-market keys are included only in this exact, opt-in query;
   the legacy scheduled capture is unchanged. A mismatch in returned quota accounting or
   failed expanded receipt leaves the legacy core archive intact and holds
   further provider work in that run. No scheduled invocation, entitlement
   confirmation or production activation has been made.
7. For a wholly pregame authentic raw snapshot, use the existing verified
   player crosswalk and publish aligned draws before odds observation.
   For a supplied snapshot use `run_expanded_pilot` with one authorized expanded
   storage attempt. For a verified replacement slot use its private
   `run_verified_slot_pilot()` private handoff and existing archive binding;
   never publish the same capture twice. Require verified scope and no AI requests by default.
   Compare cross-book coverage, hold missing peer books, invalid settlement,
   identity/chronology mismatch, unverified combined quotes or missing
   aligned evidence. Only aggregate counts may leave the private boundary.
8. Validate actual signed-in V2 behavior and separate predictive calibration,
   forward results/CLV, and promotion gates; never call successful storage
   proof a validated betting edge.

Resume from the first held check. A successful disposable SQL test proves the
draft behavior, not that hosted tables are deployed. A successful private
pilot is not a production release or proof of profitability.

## Provider documentation review — 2027-01-01

The public provider documentation resolves the **request-unit** question,
not actual account availability or live book coverage:

- [API reference](https://prop-line.com/docs): bulk sport odds accepts lists
  of markets and bookmakers, the `line_type=main` filter, and `max_age`.
  The bulk slate is a single request; quota response headers report the
  authenticated account's current usage.
- [Billing-unit explanation](https://prop-line.com/cheapest-player-props-api):
  the provider bills by request rather than multiplying by the count of
  markets/books. The existing three-market and replacement eleven-market
  queries should each debit one request.
- [NBA reference](https://prop-line.com/nba-odds-api) lists all eleven
  intended stat categories. Exact codes for the three two-stat combinations
  are documented in the [PR](https://prop-line.com/odds-api/nba/points-rebounds),
  [PA](https://prop-line.com/odds-api/nba/points-assists), and
  [RA](https://prop-line.com/odds-api/nba/rebounds-assists) pages.
- [Pricing](https://prop-line.com/pricing) distinguishes request and transfer
  limits. The published Hobby tier is $9/month, 5,000 requests/day and 25 GB
  compressed transfer/day. [Terms](https://prop-line.com/terms) exclude only
  Caesars, bet365 and Circa from lower-tier book access. Our five book keys
  are Hard Rock, DraftKings, FanDuel, BetMGM and Pinnacle; none is an excluded
  book. No Fliff or new subscription is needed for this query.

Record the reviewed source, verification time and expiry in the private
operator's exact-query entitlement evidence (source `provider_documentation`,
core_units=1, expanded_units=1), after confirming the active account plan.
Do not manufacture a current account quota or enable the job based on these
public sources alone. The next existing eligible slot must prove the actual
one-unit debit from authenticated response headers; any accounting mismatch
holds expansion. Request count does not measure transfer bytes: the
main-lines-only filter, existing source/payload caps, metadata-only DB
acknowledgements and deliberately single pilot limit exposure. Compare actual
provider transfer and Supabase usage before repeat activation.

Documented market support does not promise all five books quote the same
player/line at matching timestamps. Missing or stale coverage remains a hold.
No authenticated provider request was made during this review.

## First pilot coverage and egress baseline

The verified slot's private pilot now reports all eleven market categories
from the same captured board and authenticated expanded archive. Per-market
counts distinguish fresh two-sided main pairs, Hard Rock contracts, exact
contracts with at least three distinct peer book keys, and the subset
with a unique two-minute synchronized observation window. The report has
no odds, contract identifiers, names or price selections, and performs zero
additional provider or database requests. Counts do not establish settlement
equivalence or model performance.

Read-only management observations on 2027-01-01 show the NBA and NFL manifests
were still dated 2026-12-30, with the last observed shared limit of 5,000
requests/day and an expired reset. This is historical account-plan evidence,
not fresh usage or REST recovery. Aggregate pg_stat_statements classifications
showed 51,636 board-chunk and 38,153 history-event REST-shaped statements;
these are cumulative statements, not request transfer sizes or current billing
cycle measurements. Investigate those paths before repeat activation;
the project remains on the Free plan. Do not alter shared production/NFL jobs
or infer actual egress from these counters.

## NBA browser transfer reduction (development)

The NBA client checks a narrow authenticated manifest (generation timestamp and
total quote count, cached for at most 45 seconds) before downloading a heavy
event board. The board query is pinned to that generation; the client keeps
only the current generation in memory, at most 32 event boards, and reuses
the exact same bytes while its generation remains current. The old 15-minute
quote freshness, pregame restrictions, exact main-line matching and auth epoch
remain enforced. Changed generation, stale manifest, mixed chunks, denied
REST or session change cannot return actionable cached prices. A missing
generation or raced empty board fails closed, without a fallback read.
NBA 402/429 responses hold further NBA reads for at least five minutes (or a
longer Retry-After), including a manual cache clear. No new polling interval,
public access, persistent browser odds storage or provider call is introduced.

Management catalog checks confirmed both manifest and chunks already have
owner-only authenticated SELECT policies, RLS enabled, and no anon SELECT;
no hosted schema or grants are changed. The synthetic five-minute scenario
used five small metadata reads and **one** heavy board transfer instead of
five heavy transfers. That is 80% fewer heavy transfers in that scenario,
not a measured bandwidth/billing improvement. Changes apply to NBA only,
not NFL or production. Recheck actual egress and signed-in results after REST
recovery; do not assume this alone will keep the Free plan within its limit.

## Optional NBA historical game benchmark transfer projection

On 2027-01-01, a read-only server-side aggregate of all 254 archived NBA
games counted 394,370 closing rows; 1,420 were explicit main moneyline,
spread, or total rows. Full JSON measured 137,323,046 bytes versus 463,302
bytes for those complete main-market objects (**99.66% less uncompressed
JSON** for this particular projection). This is observed stored JSON size,
not measured network bytes, billing, or a reduction across all workflows.
A further aggregate classified 30,953 closing-select-shaped historical
statements, which are cumulative counts and not a billing meter.

The optional draft `scripts/v2_nba_main_game_history_draft.sql` is a
service-role-only, security-invoker RPC. It returns one specific NBA event's
main game market objects in original order, preserving duplicate/conflicting
rows, all timestamps, opening fields and prices. Malformed or oversized data
holds instead of truncating. NFL game benchmarking, prop history, original
archive rows and existing schedules remain unchanged.

After REST recovery and explicit authorization, review the draft against the
host catalog; deploy it only through the authorized migration route.
`scripts/v2_nba_main_game_history_preflight.sql` must verify permissions
and the invoker/stable settings. Test the exact private RPC once on an
existing NBA event after recovery; do not call it from the browser or log
returned rows. Only then intentionally use the optional benchmark flag
`python -m scripts.propline_game_benchmark --nba-main-projection`.
Missing/denied RPC is a hold, not an automatic bulk fallback. The flag is
not added to the existing scheduled workflow. The before/after benchmark
parity tests cover opening, closing and historical learning; no model
threshold, evidence requirement, or promotion rule is changed.

## Recovery evidence freshness and tested commit continuity

The authenticated REST gate emits the verified probe's completion timestamp
and exact workflow head SHA. At each subsequent private access, enforce the
15-minute age limit again, including immediately before each identifier read
and before aligned-receipt or expanded-capture requests. A timestamp-free,
future, expired or malformed proof cannot authorize a read/write. The launch
check additionally requires the proof SHA to equal the actual current head.
If a probe expires during an operation, hold the next operation rather than
retry automatically; previously acknowledged data remains private.

A deliberate request-only commit does not trigger V2 pricing CI. To preserve
the exact tested code without a deadlock, provide `release_sha` (the tested
code commit), `head_sha` (actual V2 branch tip), and `request_commits` (complete
authenticated GitHub commit objects, oldest-to-newest; maximum four). Read
each complete commit/diff from GitHub; do not use abbreviated or paginated
partial diffs. The gate verifies a continuous single-parent chain ending at
the actual tip. Every intervening commit must change only the existing
`.github/v2-nba-rest-probe-request.json` request file (added or modified).
A merge, rename, additional path, missing parent, untested code, or stale CI
holds release. Use the exact tested head with an empty chain if no intentional
requests intervene. The probe head must match the verified tip. Proof and
CI continuity never grant production promotion or validate betting results.

## One-slot pilot: runner isolation

The optional injected expanded pilot uses the same existing writer lease and
due-work decision as the core NBA capture. The runner gives it a hard
one-request provider budget with zero retries and projects the already-read
manifest/quota/refresh-state data from inside that lease for the readiness
check. The supplied earlier metadata cannot override the locked snapshot.
Missing, stale or inconsistent shared metadata holds the pilot. With a verified
slot, the existing P/R/A archive and freeze step are preserved. Whether the
expanded capture succeeds, is held, fails, or is not due, the pilot run never
executes the separate grading/result-probe or full-report path. The ordinary
scheduled runner retains the existing two-request budget, grading and report.
This is still disabled by default; no scheduled change or live invocation.

## Executable recovery operator (read-only)

Once there is evidence of the reset, make the existing intentional metadata
REST request first. After it succeeds, obtain the three catalog preflight rows
and the release metadata JSON through authenticated management SQL using
the exact four files in steps 4–5. The catalog results must be current and
must describe the same private project. Assemble only those aggregate objects
in a temporary private file with keys `expanded_schema`, `aligned_schema`,
`private_research_schema`, and `metadata`; the schema results are single
row objects, and metadata is the value of the SQL `metadata` column
(not the enclosing row). Do not commit
this file, include odds, or supply customer/user data. Metadata expires
after 60 seconds, so capture it immediately before the operator run.

From the trusted private environment with authenticated GitHub CLI, run:

    python -m scripts.v2_nba_recovery_operator --dashboard --catalog-file /private/catalog.json

This is diagnostic-only. It checks the actual remote V2 branch tip, exact
CI run and both jobs, complete request-only chain (up to four), and latest
executed recent recovery proof for that tip. It holds before creating a REST
transport if any evidence is invalid, incomplete, stale or from another SHA.
It fetches no odds and does not perform migrations. A changed branch tip
blocks subsequent access.

After valid schema and board/quota evidence, deliberately invoke the same
operator with `--dashboard --probe-tables` and freshly sampled metadata. Only this mode
uses the existing service-role environment variables; it reads at most two
identifiers, never their values in the output, rechecking proof age and
branch continuity. The first REST failure or expired proof ends the attempt.
If quota metadata expires during the reads, the operator reports a hold
rather than renewing it automatically. No provider calls, database writes,
retries, schedules, or promotion. `READY_FOR_PRIVATE_DASHBOARD_PILOT` additionally proves
the hosted dashboard catalog/permissions preflight, not actual owner access,
a live deployment, or a validated betting edge. The original operator mode
without `--dashboard` still accepts the two-schema catalog for a supplied
snapshot pilot only; it is not the full V2 dashboard launch check.

## Browser generation coherence (development)

All authenticated NBA board rows carry their pinned manifest generation
through the existing player-name bridge. The current generation is checked
again when displaying the private odds panel, building exact Hard Rock
player quotes, or displaying the selected game's paired-market status.
A previous game's older generation is held as last-confirmed evidence
while a newer game is downloading; it cannot be selected for a ticket.
An invalid/regressed manifest, expired generation, 402/429 cooldown or
session clear holds the old rows. A successful same-generation refresh may
reuse existing board bytes without a price flicker or another download.
This adds no REST queries, no provider requests, and no new persistence.
The NFL path, model and actual displayed market lines are unchanged.
Offline tests cover the actual page action wiring and cross-game transition;
signed-in production verification is still required after REST recovery.

## Verified slot handoff timing

Coverage counts describe the exact captured board at the start of the private
pilot. They are diagnostic, not live tickets. The verified-slot research
handoff must use the real, advancing clock through the aligned simulation
bridge. Recheck settlement authorization, quote age, capture freshness,
identity validity and tipoff at evaluation completion, even if they were all
valid at the start. A long-running evaluation may produce
`EVALUATION_EXPIRED` with no joint result. The original stored snapshot is
unchanged; no provider request, second write, promotion or automated retry
is allowed. A synthetic real-bridge regression verifies expiry both while
the capture itself is still fresh (a quote has aged out) and after the
capture window ends.

## V2 dashboard preview and report boundary

`nba-v2.html` is the separate NBA V2 market comparison page, linked from
the development NBA page. The existing NBA tools remain reachable and are
explicitly labeled as existing tools. The page consumes only the aggregate
`data/nba-v2-coverage.json` contract. The committed initial state is
`WAITING_FOR_LIVE_PILOT`; absent evidence is shown as unknown, never zero
or a fictitious successful run. No raw price, player name, event ID or ticket
is exposed and refresh is a static report read, not a provider/REST call.

A successful real `run_verified_slot_pilot` now returns an allowlisted
`dashboard_report` derived from its exact archive coverage; the private
research result remains private. Only an authorized operator may publish
that report after verifying a real (not synthetic) live run, never the
whole returned pilot object. The recorded time describes the coverage
observation, not a claim that prices are presently available. The report
validates all eleven markets, five book keys and count identities on both
producer and browser. No automatic publication, promotion, betting picks
or changes to NFL. This is a new V2 coverage UI and report boundary,
not the final private recommendation endpoint or completed V2 launch.

## Full-market verified-slot research

The original three props must not disappear when the expanded capture is
enabled. The verified replacement-slot handoff now selects all eleven
supported markets for research; core P/R/A rows are normalized from the
exact original raw board, whose source digest has been authenticated against
the expanded receipt. Expanded rows must match that receipt, and exact game
markets retain their existing separate checks. The core database writer
still stores its original P/R/A rows; this does not claim a content readback
of that core table. The supplied-snapshot expanded-only helper maintains its
existing default. A core-only call incorrectly paired with an expanded
receipt still holds. No extra provider request, database read or write is
introduced, and every market still needs verified independent settlement,
synchronized peers and aligned pregame evidence. A real-bridge synthetic
test proves that a core points ticket and an expanded PRA ticket are both
evaluated in the same research run without duplicate player legs. Tampering
even with a core row invalidates the full source binding.

## Private feed: one opt-in capture-to-dashboard run

The V2 dashboard now also contains a separate, signed-in private research section. Its manual load performs one owner-scoped REST read; public coverage remains a separate static aggregate. No scheduled private feed read or publication is enabled. The draft `docs/v2_nba_private_research_feed_draft.sql` still requires reviewed hosted deployment after recovery. Check `scripts/v2_nba_private_research_preflight.sql` through authenticated management SQL; it must return `PRIVATE_RESEARCH_SCHEMA_VERIFIED`. The actual REST proof, release SHA, and fresh hosted schema check remain mandatory. Signed-in browser acceptance must independently prove owner access, anonymous denial, expiry, and held-state behavior.

After obtaining these proofs and independently verified settlement and pregame evidence, the trusted server-only operator may explicitly compose the existing `ExpandedSlot` with a `PrivateResearchPublisher` using the dedicated `ResearchFeedTransport`. The owner UUID and service credential must come from private, authorized configuration; never place them in a public report or client script. The publisher authorization callback returns exactly `(rest_proof, research_schema_preflight, schema_observed_at)` from authenticated sources; it must not issue automatic recovery or schema requests.

In that private Python process, using already authenticated inputs:

```python
from scripts.nba_crossbook_forward import main
from scripts.v2_nba_private_feed_publish import PrivateResearchRun

run = PrivateResearchRun(
    verified_slot, authorized_publisher,
    verified_settlement=verified_scope,
    evidence=verified_aligned_receipts,
)
summary = main(private_research=run)
```

This is not a new CLI switch or a scheduler. A missing publisher proof holds before constructing the store or reaching the provider. The capture and publisher must bind to the same tested release; quota, existing due-slot, and provider entitlement gates remain unchanged. Preserve and freeze the original core capture as before. Only an acknowledged expanded capture can enter the private research handoff. The shared odds writer lease is released before simulation and feed publication; the monotonic database generation guard prevents an older report from replacing a newer report or hold. At most one existing due-slot provider request and one additional private publication RPC are possible. A missing settlement scope publishes only a hold, never an approved recommendation. Unknown acknowledgement does not trigger a retry or readback. The returned/logged summary contains counts and states only, not raw snapshot, private feed, owner UUID or ticket odds. No default NBA scheduled behavior or NFL change is authorized by this code.

## Complete NBA capture contract — game and player markets

The previously documented eleven-market replacement query did not explicitly request `h2h`, `spreads` or `totals`, although the downstream engine accepts those markets. PropLine's [API reference](https://prop-line.com/docs) documents these game-market keys and explicit market lists; its [NBA reference](https://prop-line.com/nba-odds-api) describes both game and player markets. The opt-in replacement request now explicitly lists all fourteen categories, five existing books, the main-line filter and existing freshness settings. The old eleven-market entitlement cannot authorize the new request. Do not assume the account supports the broader query or that it debits exactly one unit: verify the exact entitlement and one-unit accounting before activation. No new provider request or account charge was initiated by this change.

The raw provider snapshot digest binds game markets as well as prop markets. The original core three-market archive and separate eight-market expanded prop receipt are unchanged; game coverage and game estimates use the same verified in-memory snapshot, not an independent game-quote archive or extra pull. Coverage v2 records one canonical two-sided contract per book/game market (home side for moneyline/spread, over for total), requires exact matching lines and synchronized quote windows, and rejects stale or incomplete game pairs. The V2 dashboard accepts the new fourteen-market aggregate schema only; old eleven-market snapshots cannot masquerade as complete coverage. All counts remain observational; game and player settlement, pregame simulation, live feed verification and model promotion are independent gates. The existing scheduled NBA and NFL request lists are unchanged.

Verified slot research also includes a separate bounded game-only ticket pool (moneyline, spread, total) alongside player-containing combinations. Both share the same capture, overall ticket limit, and evidence validation; same-game game-only probabilities require a verified frozen score distribution. Multi-game and mixed combinations remain bounds-only, absent evidence stays held, and no combined price or payout EV is inferred. No additional provider or hosted read/write is enabled by this change.

The default private publication now covers all three formats in a single bounded evaluation: two-leg same-game, two-leg multi-game, and three-leg mixed research. Game-only and player-containing families are interleaved across formats within the existing 64-ticket research and 20-ticket projection limits. An explicit kind and valid leg count remain supported; `ALL` uses the default 2/2/3 policy. One captured board, one evidence batch, one private projection, no additional provider/storage requests. Absence of valid candidates or evidence is never filled with invented tickets.

## Secret-backed hosted dashboard identifier verification

After the three **actual hosted** catalog preflights verify and the restriction
has lifted, the existing intentional request file also supports the explicit
`dashboard_tables` mode. It runs on the tested V2 branch, through the same
first-attempt, exact-file, expiry gate; never on a regular push or rerun.
This mode uses the existing secret-bearing runner, then checks one bounded
metadata manifest and reads at most one non-quote identifier from each of
the expanded and aligned tables in the same session. Responses are capped at
2 KiB per read, no identifier values are logged, no writes or provider calls
are permitted, and the first malformed response or transport failure stops the session. A valid but
stale manifest is marked stale; identifier access can still be verified, but
the separate pilot freshness gate remains held. A successful run is valid fresh REST proof for the request commit; it does not
prove browser owner access, live cross-book coverage, or model calibration.
Do not use this mode until catalog and initial recovery checks are complete.

## One-game aligned simulation operator (development)

The private receipt storage session and Node aligned evaluator are now connected
to an explicit odds-independent capture path. From a trusted server environment,
use the current authenticated ESPN games, injury and roster snapshots and NBA
context snapshot (including the separately identified expected-only NBA CDN
fallback when eligible). Use the exact ESPN game ID; the fixture must be within
the existing six-hour publication window. The CDN fallback requires a game
within three hours and a still-valid 15-minute observation. No inferred identity,
minutes, role or eligibility is added to make the receipt pass.

Run the aggregate-only diagnostic before allowing any write:

    python -m scripts.v2_nba_aligned_capture --data-dir /private/authenticated-nba-data --game-id <ESPN_GAME_ID>

The diagnostic requests the actual 100,000-draw engine and all eleven prop
markets in one in-memory Node subprocess. It prints counts/status only and
discards raw draws. The existing 1.5 MB storage cap, 32 MB bridge input cap,
180-second subprocess timeout, verified crosswalk, model eligibility and exact
receipt digest validation all apply; missing evidence or oversized receipts
hold rather than clipping players/markets or creating a second capture. An
oversized run returns only aggregate encoded byte counts (game, participation,
base-stat and combined-stat vectors), eligible-player and vector counts. Use
these measurements to evaluate storage/encoding changes without raising caps
blindly or disclosing any draw data.

### Lossless V2 aligned vectors

The existing receipt schema and 1,500,000-byte hosted cap are unchanged.
Vector strings support the original raw-deflate/base64 uint16 representation
and a versioned `b1:<width>:<base64>` representation. The latter losslessly
packs each unsigned integer (1–15 bits) in original draw order before raw
deflate; the encoder chooses the shortest representation, including the
legacy one. Both Node and Python decode the exact 100,000 values with strict
base64, decompressed length, bounded output and trailing-stream checks.
The fixed `sum1` marker is allowed only on a combined market whose complete
same-player component vectors are already independently eligible and stored.
The producer compares every reconstructed sum against the original ordered
combined vector before sealing; the evaluator and publisher independently
reconstruct and reject missing, recursive or overflowing components. Market
eligibility sides stay separate; a missing/held component is never inserted
or promoted. Combined vectors without complete components stay explicit.
Legacy receipts remain readable. Receipt digests still bind the exact stored
representation, and no hosted schema or cap change is required.

2027-01-02 read-only diagnostic on the same genuine upcoming-game source
snapshot: 8 matched identities, 7 eligible players, 28 market vectors,
100,000 draws. Before encoding, 2,082,646 bytes was held; after encoding,
1,456,968 bytes passed the full Python receipt validation (30.04% smaller,
43,032 bytes below the cap). No hosted write, extra provider call, model
adjustment, or betting validation. This is one game; other fixtures with
larger complete receipts must still hold rather than shed evidence.

### Explicit secret-backed one-game publication

The development workflow `v2-nba-live-aligned-capture.yml` uses the existing
GitHub Actions service-role secret, not a local key or a browser key. The
separate `docs/v2_nba_aligned_catalog_draft.sql` is a review-only hosted
migration for one stable, security-invoker, service-role-only metadata RPC.
It repeats the existing aligned catalog check and returns server observation
time; no receipt/player rows or prices. Deploy this draft only after disposable
SQL CI and verify the hosted ACL, role behavior and exact result first.

After that, and after the exact V2 code commit passes both CI jobs, request a
specific genuine upcoming game by modifying **only** the existing
`.github/v2-nba-rest-probe-request.json` with ordinary `dashboard_tables`
mode, a fresh unique request ID and expiry (maximum 30 minutes), plus the
explicit `aligned_game_id` (numeric ESPN game ID as a string). This is the only
request shape enabling the new workflow; an ordinary dashboard probe remains
read-only. A first-attempt, single-parent push of exactly that one file is
required. The new workflow waits only for the same-SHA independent successful
REST readiness workflow (bounded GitHub metadata checks), checks the exact
CI/request chain, uses the authenticated production main source checkout, and
runs one real pregame simulation. It performs at most two small read-only
catalog RPCs and one receipt publication attempt, with fresh proof, current
request/branch and actual pregame timing rechecked immediately before access.
The existing receipt size/time/eligibility checks remain mandatory. No odds
provider/AI requests, automatic reruns, private draw artifacts, schedule,
production model changes, NFL changes or promotion. A successful result is
the first real private receipt acknowledgement, not launch or betting proof.

For an explicitly authorized live test only, in the trusted clean checkout of
the exact V2 branch tip, use `capture_and_publish` instead of the diagnostic:

```python
from scripts.v2_nba_aligned_capture import capture_and_publish, read_sources
from scripts.v2_nba_recovery_operator import gh_api
from scripts.v2_nba_private_receipts import ReceiptTransport

summary, evidence = capture_and_publish(
    *read_sources(authenticated_data_dir), exact_game_id,
    api=gh_api,
    catalog_loader=authenticated_aligned_catalog,
    transport_factory=lambda: ReceiptTransport(private_url, private_service_key),
)
```

`authenticated_aligned_catalog` is a trusted callback, not user or client input:
return exactly `{"aligned_schema": preflight_row, "observed_at": db_timestamp}`
from the authenticated hosted `scripts/v2_nba_aligned_receipt_preflight.sql`
catalog check and contemporaneous server clock. The operator checks this at
most twice (before simulation and immediately before publication), and rejects
evidence older than 60 seconds. It independently verifies current GitHub CI and
recent REST proof before simulation, then rechecks the branch/recovery gate before
storage. `db_reads` refers to private Data API receipt reads (none); the separate
`catalog_checks` counts management-catalog attempts. `db_writes` counts attempted
receipt writes, not necessarily acknowledged ones. There is no CLI write flag,
scheduled invocation, data-source network request, odds/AI request, new schema,
or production deployment. Keep `evidence` in private memory only for the next
verified slot handoff, never a log, public artifact or JSON file. Missing or
ambiguous acknowledgement holds without retry. A real hosted acknowledgement
is still required; synthetic regressions do not count as live receipts.

## Explicit expanded coverage runner (development)

The request-only gate permits a separate `expanded_entitlement` object, never
together with `aligned_game_id`. It contains the exact current `PATH` and
`QUERY`, source, explicit entitlement, exact one-unit cost for both queries,
and verification/expiry timestamps. It is operator evidence, not a credential
or a raw odds snapshot. The runner verifies the same-commit REST proof,
service-only catalog, bounded identifier checks, and the shared writer-lease
metadata before one already-due slot; no forced capture and no scheduled
activation. The new catalog RPC draft must pass disposable SQL and be reviewed
before hosted application. The runner reports fourteen-market aggregate
coverage only. It does not publish an owner feed, assert settlement equivalence,
promote a model or deploy the app. Use only as a replacement for a due capture;
do not retry a failed capture automatically.

### Owner-scoped research handoff (development)

An independent service-only catalog extends the existing expanded catalog
with the exact private research schema preflight and one explicitly configured
owner UUID. The binding starts empty; an authorized operator must configure
it in the hosted database separately. No public/client owner parameter or
new grant on auth.users. The catalog is an invoker function, and the binding
table has forced RLS and no anonymous/authenticated grants. No UUID is
written into the repo or workflow logs.

The request gate permits `private_research: {"evidence_game_id": null}` (or
one exact numeric ESPN game ID) **only** together with the existing expanded
entitlement object. The normal coverage-only request is unchanged.
Before any provider call, the committed independent settlement review must
approve Hard Rock plus at least three peers for one market. The separate
catalog and identifier probe must succeed. Optional evidence recovery is
bounded to one exact-game digest query (at most two rows), then one exact
receipt validation; a missing or ambiguous match is not a joint probability.
The existing shared due-slot and one-request caps stay in place. The
existing PrivateResearchRun publishes only its own exact verified snapshot,
with the same SHA and owner, no extra provider or AI call. Without a genuine
current acknowledged projection, this is a hold, not a release.

The initial review remains empty; see v2_nba_settlement_review.md. This is
intentional, not an indication that a synthetic or historically stale report
should be published on the live account.
