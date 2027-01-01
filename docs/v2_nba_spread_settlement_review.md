# V2 NBA full-game spread settlement review — held
Reviewed December 31, 2026 (Eastern). Research only; no sportsbook market is
approved by this note. No odds pulls, production changes, or NFL changes.

## Source findings
- Hard Rock Bet NBA guidance: https://app.hardrock.bet/leagues/basketball/nba
  describes overtime as included in NBA markets by default unless specified
  otherwise.
- Hard Rock Bet basketball guide: https://www.hardrock.bet/sportsbook/basketball
  explains ordinary whole-point spread pushes and refunds.
- State-specific rules directory: https://www.hardrock.bet/all-house-rules
  says sport-specific provisions take precedence and rules may change.
- Florida source: https://www.hardrock.bet/fl/house-rules/ — the page title was
  accessible but the detailed rules remained at the loading placeholder in
  both search retrieval and browser inspection. Do not infer Florida rules
  from another jurisdiction. Action/void, interrupted or postponed games,
  venue or schedule changes, correction and grading exceptions have not
  been verified for this specific account jurisdiction and market.

## Technical evidence
The independent NBA possession engine plays four 12-minute periods and
continues with five-minute overtimes until the scores differ; saved score
distributions contain those final scores. Exact home spread arithmetic adds
the signed home line to the final home-away margin. Positive/negative/zero
mean home win/loss/push with the complementary away result. All 241 supported
half-point increments from -60 through +60 are compared against the frozen
distribution for the synthetic regression.

The scoreboard gate keeps verified independent final-score grading separate
from full-game completion evidence. Both final statuses and zero clock,
consistent period counts, all period scores, correct cumulative totals and
tied regulation/intermediate overtime scores are required. Missing period
data holds completion evidence rather than inventing it or discarding an
otherwise verified independent final score.

Even a matched final-score sequence is not settlement authorization. Obtain
the current Florida rules and actual exact contract semantics, verify normal
action/void scope and any exceptions, and reproduce the settlement evidence
before enabling private ATS outcome metrics. A real completed cohort and a
fresh private pregame binding still need testing. No automatic promotion.
