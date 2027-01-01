# V2 NBA frozen joint game-score research

New independent 100,000-draw NBA captures retain canonical home/away score
cells in the version-2 distribution certificate. Each cell count is
reconciled against the margin, total, home and away histograms at capture;
the canonical joint bins and the existing forecast identity are digested.
Verification checks the joint totals and both marginals independently.
Existing version-1 marginal-only receipts remain readable and gradeable;
they cannot supply a multi-leg same-game joint probability and are never retroactively rewritten.

`jointGameCounts(record, legs)` evaluates one to three distinct main-game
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

## Game SGP generator integration

`scripts.v2_nba_game_parlay_pipeline.run_game_sgps` accepts the original private
cross-book board, its capture identity and timestamp, independently approved
pair scope, a frozen NBA receipt plus authenticated pregame publication proof,
and optionally a bounded list of exact combined ticket quotes. It calls the
existing NBA research slate and SGP candidate constructor, then the local Node
joint bridge in one bounded batch. It never requests quotes or calls AI.

The same-game path supports two- or three-leg NBA game-market SGPs. Each ticket must map
to one distinct provider fixture and exactly one official frozen fixture by
home, away, and tipoff. Quote observations must follow the forecast and the
verified publication second, and remain fresh and pregame through evaluation.
Old marginal-only receipts with multiple same-game legs, mismatching or duplicate fixtures, stale quotes,
and missing publication evidence hold the joint calculation. An expired
settlement scope or capture holds the result before pricing.

The bridge reconciles the private outcome histogram and Monte Carlo lower bound.
A missing combined Hard Rock ticket quote leaves the correlated probability
visible for research but no payout calculation. An ambiguous, stale or wrong
book ticket quote is held. Even a matching quote only yields an all-win
research lower-return diagnostic assuming all other outcomes lose; exact
push/void settlement, independent validation, player legs, cross-game calibration
and production-facing integration remain separate gates. No recommendation,
provider request, database request, or model promotion is performed. The
caller remains responsible for authenticating the source artifacts and quotes;
structural verification is not proof against fabricated source metadata.

## Multi-game and mixed-game tickets

`run_game_parlays(..., kind="MULTI_GAME"|"MIXED")` reuses the same cross-book
market candidate pool and bounded generator (up to six legs, 64 tickets).
It groups by exact event and deduplicates recurring game groups before one
local receipt-verification batch. A one-leg game group can use the relevant
verified marginal in a legacy receipt; groups with multiple legs require the
actual newer joint cells. Every game group must pass fixture, publication,
chronology and freshness checks or the entire ticket is held.

There is no joint slate simulation and therefore no calibrated cross-game point
probability. For game-group modeled hit rates p_i, the all-win interval is
[max(0, sum(p_i)-(k-1)), min(p_i)]. The additional sampling interval composes
approximate Bonferroni-adjusted Wilson bounds; neither interval covers model
miscalibration. This permits unknown dependence across games. No product of
individual probabilities is presented as a verified combined hit rate. Exact
combined quotes, if supplied, only enable research return bounds under the
all-other-outcomes-lose convention; pushes/voids and actual ticket settlement
are not priced or validated. Cross-book discrepancy selection is unchanged.
