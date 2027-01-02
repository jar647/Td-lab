# NBA V2 — cross-book settlement audit (2027-01-01)

**Research only; no live book/market approval issued.** Identical player, side, line and time do not establish identical betting contracts. The following public rules are observations, not confirmation of the exact terms of a quote delivered by the provider. No regional routing feature, new provider pull, or production change is introduced.

| Book | Documented observation | Consequence for V2 |
|---|---|---|
| Hard Rock | The NBA FAQ describes full-game overtime inclusion and cancellation if a listed player never enters. The injury insurance page describes separate bonus-bet treatment for qualifying injured-player wagers. | Keep cash settlement and bonus-value economics distinct. Verify the actual offer and applicable full rules before issuing approvals. |
| DraftKings | The published September 2026 house rules describe an injury/illness early-exit cancellation for certain full-game NBA player wagers, with unders and already-decided wagers excluded; published exceptions also cover certain combined-player markets. | Do not treat affected over/under prices as a symmetric two-way market. Determine applicability per market and actual quote; a game-market comparison is a separate question. |
| FanDuel | Published player-performance rules describe action upon taking the court and overtime inclusion. | Participation alignment alone does not establish matching all grading, cancellation and correction terms. |
| BetMGM | The regulator-published November 2025 rules describe overtime for props and participation without a starting requirement. | Verify current version, offer-specific terms and correction rules; no inferred approval. |
| Pinnacle | Basketball rules describe action on player participation and a distinction in basketball statistic settlement timing, with later corrections after final settlement excluded. | Verify exact stat definitions, interruption and correction policies, including for combination stats. |

## Public sources reviewed

- [Hard Rock NBA FAQ](https://app.hardrock.bet/leagues/basketball/nba), [house rules](https://www.hardrock.bet/all-house-rules) and [injury insurance](https://www.hardrock.bet/sportsbook/player-injury-insurance/).
- [DraftKings published house rules, September 2026 — general basketball settlement, p. 46](https://boothillcasino.com/wp-content/uploads/2026/10/KS-DKE-House-Rules-v13.0-EN-CLEAN-9.2.26.pdf#page=46) and [DraftKings basketball rules](https://sportsbook.draftkings.com/help/sport-rules/basketball?intendedSiteExp=US-OH-SA).
- [FanDuel published rules, August 2026](https://policies.fanduel.com/SB/NJ/2026-08-27T12-13-39.html), NBA player performance section.
- [BetMGM regulator-published rules, November 2025](https://massgaming.com/wp-content/uploads/BetMGM-House-Rules-11.24.25.pdf), basketball player props.
- [Pinnacle betting rules](https://www.pinnacle.com/en/future/betting-rules), basketball competitor statistics and NBA player statistic settlement.

These are examples of published terms, not a geographical eligibility analysis and not proof of terms attached to every current feed quote. Do not use promotional bonus value as cash expected return, or treat voided overs and losing unders as complementary outcomes.

## Implemented decision boundary

`SettlementScope.market_rules` optionally records an independently reviewed target fingerprint for each market. Each book's two sides must both match the applicable target fingerprint; target approval is also required. A missing explicit fingerprint, mismatch, one-sided exception or expired approval holds that market/book pair without excluding separately approved markets. The comparison identifier binds the complete market fingerprint map. The legacy single-rule interface remains available to existing explicitly scoped callers.

Three distinct synchronized compatible peer books are still required. Raw coverage may include discrepant rules for observational purposes, but those prices are not used for two-way de-vig research until compatibility is proven. If DraftKings is held on an affected player market, three other eligible peers must actually qualify; otherwise no research candidate is returned. This is a guard, not a blanket prohibition on a sportsbook or a finding that any remaining book is compatible.

Outstanding for live approval: obtain actual contract-level terms for the exact provider markets, include participation, injury/void, push, overtime, interruption, result/stat definitions and post-result correction rules as relevant; audit both sides; attach current authoritative source and validity window. This public-source review does not certify any quote, jurisdiction, game or actual betting edge.
