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
  ID crosswalk for the exact fixture. Crosswalk fields are provider/model IDs,
  team, provenance source, verification time and expiration after tip.
  Names and numeric-ID equality are never substitutes for this mapping.
  A roster conflict or duplicate identity blocks capture.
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
A genuine provider-to-model identity crosswalk, authenticated private
publication mechanism and a fresh real pregame run with that mapping are still
needed. Tests are synthetic/offline and verify the code boundary, not live
provider coverage, model calibration or profitability. Props in multi-game
tickets and expanded player markets remain a separate step.
