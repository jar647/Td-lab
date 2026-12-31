# Game simulator exact-market validation (V2 research)

Run `scripts/v2_game_forward_validation.sql` against the private database using a
read-only authorized connection. The query emits aggregates only. Do not publish
individual odds, fixture IDs, raw receipts, or database credentials.

The audit joins scheduled-primary market captures with completed-game history by
exact forecast, model, fixture and timestamp identity, and requires both quote
observations, the fetched board, and the persisted receipt to predate kickoff.
It groups by sport, engine signature, market, and quote timing. For consistency,
moneyline Brier is conditional on decisive games; spread and total error is MAE.
The direction ROI is a retrospective diagnostic using recorded prices; it is not
a simulated ticket, a validated probability, proof of execution or a prediction
of future returns. Pick'em games are counted separately; neutral projections
are not selections. Positive favorite-margin bias indicates overprediction of
the market favorite's realized margin, negative bias indicates underprediction.

The later-pregame group is evidence of an actual later decision snapshot, not
information known when the independent forecast was frozen. It must not be
used as an original-forecast feature. Engine revisions and original timing
cohorts must never be pooled for model promotion. A spread directional tilt by
itself is not proof that a correction improves accuracy.

No model is approved by this report. Before release, compare independently
frozen challenger predictions against the identical decision-time market and
independent forecast on a prospective chronological holdout, require meaningful
paired improvements and calibration, and assess execution/settlement separately.
