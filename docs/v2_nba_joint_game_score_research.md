# V2 NBA frozen joint game-score research

New independent 100,000-draw NBA captures retain canonical home/away score
cells in the version-2 distribution certificate. Each cell count is
reconciled against the margin, total, home and away histograms at capture;
the canonical joint bins and the existing forecast identity are digested.
Verification checks the joint totals and both marginals independently.
Existing version-1 marginal-only receipts remain readable and gradeable;
they cannot supply a joint probability and are never retroactively rewritten.

`jointGameCounts(record, legs)` evaluates two or three distinct main-game
market types on the same frozen NBA game. The caller supplies a verified
exact fixture ID, market, selected side, and line; a spread line is oriented
to the selected team. It counts aligned win/loss/push outcomes from actual
joint score cells rather than multiplying single-leg hit probabilities.
The lower bound represents Monte Carlo sampling uncertainty only. It is
not model calibration, sportsbook settlement, proof of offered ticket price,
or an expected profit estimate. No player props or cross-game correlations
are inferred. No price-bearing output or provider calls are made.

This is a research primitive for the upcoming ticket integration. A live
parlay still requires a separately verified exact combined quote, main-market
identity and freshness, full settlement terms including pushes/voids, and
prospective validation. Existing frozen slates and NFL remain unchanged.
