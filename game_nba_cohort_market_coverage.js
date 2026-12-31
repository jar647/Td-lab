'use strict';
// Exact-reference-only audit of private quote evidence. No market prices,
// contract identifiers, per-game quote details or recommendations leave this module.
const {verifyCohort}=require('./game_nba_cohort_grading');
const {audit}=require('./game_nba_ats_validation');
function coverage(original,recovery,entries,asOf,expected){
 const rows=verifyCohort(original,recovery,expected);
 const ids=new Set(rows.map(r=>r.game_id));
 if(!Array.isArray(entries)||entries.some(e=>e?.sport!=='NBA'||e.market!=='spreads'||e.cohort!=='scheduled_primary'||!ids.has(e.game_id)))throw Error('Unexpected private cohort scope');
 const result=audit(rows,entries,{asOf,settlementVerified:false});
 const exact=result.coverage.awaiting_grade+result.coverage.eligible;
 return {schema:'nba-frozen-cohort-market-coverage-v1',status:exact===rows.length?'EXACT_PAIRS_AWAITING_VERIFIED_SETTLEMENT':'MISSING_EXACT_MARKET_EVIDENCE',
  frozen_games:rows.length,exact_pregame_pairs:exact,missing_exact_pairs:rows.length-exact,
  coverage:result.coverage,settlement_verified:false,provider_requests:0,promotion:false};
}
module.exports={coverage};
