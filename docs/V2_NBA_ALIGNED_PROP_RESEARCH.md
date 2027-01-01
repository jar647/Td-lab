# V2 NBA aligned player/game research (private, not production)

The existing cross-book research screen remains the first gate. This change adds a
separate same-game player/combined-game market diagnostic to the V2 branch.
It currently covers exact full-game main points, rebounds and assists props,
and moneyline/spread/total legs; 2–3 legs; one prop per player. It does not
replace, or combine draws with, the separate independent score receipt.

## Trust boundary
- `captureAligned` runs the existing NBA game-first model exactly once, before
  seeing candidate quotes, at 100,000 draws, using the optional per-draw minutes
  output. The existing UI default does not expose that output.
- The caller must authenticate source inputs and a verified provider-to-model
  ID crosswalk for the exact fixture. The new independent source adapter
  verifies NBA.com lineup ID and ESPN roster ID by unique exact full name and
  team, never numeric equality or fuzzy aliases. Crosswalk fields include
  both IDs, normalized name, team, provenance, verification time and source
  expiry (which can precede tip). A roster or source conflict blocks capture.
  Provider event ID may be null at freeze: a later uniquely matched fixture
  and explicit Hard Rock NBA ID plus identical name are mandatory. No actual
  sportsbook quote enters the pregame model. The v2 receipt binds the name;
  legacy receipts without that corroboration do not qualify.
- The receipt privately preserves ordered player stats, participation and game
  scores from the same run, compressed without changing order. Unsupported
  player/side evidence is omitted. A zero-point active player is not a DNP.
- The caller must independently authenticate an immutable private publication
  record before evaluating later quotes. A digest or caller-provided timestamp
  alone does not establish provenance. No private receipts or provider boards are
  committed to the public repository.
- `run_prop_sgps` rebuilds cross-book research candidates from exact fresh
  Hard Rock main quotes and settlement-scoped reference prices, then checks
  aligned evidence for each player-containing candidate. Unsupported games,
  wrong player IDs, ambiguous fixtures and stale quotes hold the ticket.
  Search is bounded; truncated searches are marked.
- The joint count distinguishes win/loss/push/no-action. No-action is not a
  verified sportsbook void, and does not become a loss or a win. No combined
  odds are invented. No parlay payout EV, play, model promotion or database
  writes occur. Frequency is not a calibrated probability.

## Not yet verified
The independent bridge was checked against January 1 public NBA/ESPN
source snapshots: 59 of 60 expected starters mapped across six fixtures;
one exact-name mismatch held. A 100,000-draw pregame capture also passed for
Washington–San Antonio with five players and seven supported prop sides.
Run `python -m scripts.v2_nba_real_prop_acceptance /path/to/data` to repeat on
current authenticated source snapshots (or add `--audit-only` for identity
coverage). The runner prints aggregate counts and no private receipt.

Real Hard Rock name/ID corroboration on the live private board and hosted
private publication still need verification. The reviewed draft and bounded
server-only adapter are in the files described below. No
model calibration or profitability is inferred. Props in multi-game tickets
and expanded player markets remain a separate step.

## Private publication pilot (not deployed)

- `docs/v2_nba_private_receipt_schema.sql` is review-only SQL, not an applied
  migration. Explicitly grants the server role only insert of input columns
  and select; both browser roles are denied, table RLS is forced, and no
  caller can overwrite timestamps or mutate receipts. The server calculates
  wall-clock publication, exact text hash and size. A separate CI job tests
  these permissions against disposable PostgreSQL, not Supabase.
- `scripts/v2_nba_private_receipts.py` exposes `ReceiptSession`, using the
  existing private-service configuration. Supply a trusted callback that
  evaluates authenticated current REST probe evidence via the existing
  recovery gate; no default authorization. A 402, ambiguous acknowledgement
  or other failure closes the session. No automated retries, provider calls,
  or scheduled tasks are added. No credential/receipt is logged.
- Pilot limits: 1.5 MB raw payload, one write and one exact-digest recovery per
  explicitly authorized session; acknowledgement at most 4 KB, recovery at
  most 1.6 MB response. The normal workflow keeps the verified receipt in
  memory—no full receipt read is needed after publishing. The private table
  allows one immutable receipt in each of three two-hour windows in the six
  hours before tip. Capture must publish within 120 seconds of completion.
  This is a conservative quota-control pilot, not a live usage guarantee.
- Server-only call sequence: build/capture from trusted public sources;
  `evidence = session.publish(receipt)`; obtain later already-authorized
  private board; pass `evidence=[evidence]` to `run_prop_sgps`. Recovery uses
  `session.recover(game_id, receipt_digest)` only, not bulk reads or listing.
  Exact object digest is rechecked by Node. Receipt payload is stored as text
  to preserve the canonical JS hash. The raw compressed arrays are validated
  and never written to GitHub. The acceptance runner can test the actual
  payload offline and outputs its size, not its contents.
- Before any hosted deployment: verify schema/API exposure and private role
  permissions after the quota reset, use a fresh successful recovery probe,
  then run one authorized real pregame publication and later exact quote
  check. Review an operator-only rolling retention (suggested 48h after tip)
  and actual monthly egress before adding automated tasks. No cleanup or
  scheduler changes made here.

