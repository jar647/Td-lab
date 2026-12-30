const assert=require('node:assert/strict'),test=require('node:test');
const {evaluate,parlay,bestOffer,decimalToAmerican,fairPrice}=require('../prop_value');
const now=Date.parse('2026-12-17T15:00:00Z');
const quote={bookmaker:'hardrockbet',observed_at:'2026-12-17T14:59:00Z',commence_time:'2026-12-17T20:00:00Z',signature:'game:p:points:over:23.5',american_odds:100};
const forecast={signature:quote.signature,winProbability:.6,pushProbability:0,modelVersion:'model-v1'};
const args={matchupScore:90,minScore:80,now,quote,forecast};
test('good score does not turn an uncalibrated forecast into a play',()=>{
 const val=evaluate(args);assert.equal(val.status,'UNCALIBRATED_RESEARCH_ONLY');assert.equal(val.recommendation,false);assert.equal(val.matchupScore,90);
 assert.ok(Math.abs(val.estimatedEv-.2)<1e-12);
});
test('expensive price decreases expected value without altering score',()=>{
 const val=evaluate({...args,quote:{...quote,american_odds:-200}});
 assert.ok(Math.abs(val.estimatedEv-(-.1))<1e-12);assert.equal(val.matchupScore,90);
});
test('reject mismatched lines, stale or post-tipoff quotes, and low scores',()=>{
 assert.equal(evaluate({...args,quote:{...quote,signature:'game:p:points:over:24.5'}}).status,'EXACT_FORECAST_UNAVAILABLE');
 assert.equal(evaluate({...args,quote:{...quote,observed_at:'2026-12-17T14:30:00Z'}}).status,'PRICE_MISSING_OR_STALE');
 assert.equal(evaluate({...args,quote:{...quote,commence_time:'2026-12-17T14:59:00Z'}}).status,'PRICE_MISSING_OR_STALE');
 assert.equal(evaluate({...args,matchupScore:79}).status,'MATCHUP_FILTER');
});
test('handles pushes and requires real calibrated evidence',()=>{
 const val=evaluate({...args,forecast:{...forecast,winProbability:.55,pushProbability:.1}});
 assert.ok(Math.abs(val.estimatedEv-.2)<1e-12);assert.ok(Math.abs(val.effectiveBreakEven-.45)<1e-12);
 assert.equal(evaluate({...args,forecast:{...forecast,validation:{status:'APPROVED_OUT_OF_SAMPLE',modelVersion:'wrong'}}}).validatedValue,false);
});
test('conservative validated edge must survive price',()=>{
 const v={status:'APPROVED_OUT_OF_SAMPLE',modelVersion:'model-v1',trainedThrough:'2026-12-16T00:00:00Z',conservativeWinProbability:.51};
 assert.equal(evaluate({...args,forecast:{...forecast,validation:v}}).status,'VALIDATED_VALUE_REVIEW');
 assert.equal(evaluate({...args,forecast:{...forecast,validation:v},quote:{...quote,american_odds:-200}}).status,'PASS_PRICE');
});
test('never assumes multiplied or invented parlay payouts',()=>{
 assert.equal(parlay({jointProbability:.2}).status,'COMBINED_PRICE_REQUIRED');
 const p=parlay({jointProbability:.2,quotedDecimal:6,actualBookQuote:true});
 assert.ok(Math.abs(p.estimatedEv-.2)<1e-12);assert.equal(p.recommendation,false);
});
test('fair price converts model chance to odds and payout terms',()=>{
 assert.equal(decimalToAmerican(2),100);assert.equal(decimalToAmerican(1.5),-200);assert.equal(decimalToAmerican(2.5),150);
 assert.equal(decimalToAmerican(1),null);assert.equal(decimalToAmerican(NaN),null);
 const fair=fairPrice({probability:.55,pushProbability:0});assert.ok(Math.abs(fair.fairDecimal-1/.55)<1e-12);assert.equal(fair.fairAmerican,-122);
 const pushed=fairPrice({probability:.5,pushProbability:.1});assert.ok(Math.abs(pushed.fairDecimal-1.8)<1e-12);
 assert.deepEqual(fairPrice({probability:0}),{fairDecimal:null,fairAmerican:null});assert.equal(fairPrice({probability:.6,pushProbability:.5}),null);
});
test('offered alternate selection responds to actual prices and filters unusable quotes',()=>{
 const review=(price,line)=>{
  const offered={...quote,signature:'points:over:'+line,american_odds:price};
  return {q:offered,v:evaluate({...args,quote:offered,forecast:{...forecast,signature:offered.signature,winProbability:line===22.5?.66:.6}})};
 };
 const select=price=>bestOffer([22.5,23.5,24.5],line=>line===24.5?null:review(line===22.5?price:100,line),{minOdds:-200});
 assert.equal(select(100).line,22.5);
 assert.equal(select(-225).line,23.5);
 assert.equal(select(-195).line,23.5);
});

test('locked market stress requires a same-time two-sided main quote and never upgrades raw model',()=>{
 const paired={...quote,line_type:'main',american_odds:-110,opposite_american_odds:-110,opposite_observed_at:quote.observed_at};
 const nba=evaluate({...args,marketStressSport:'NBA',quote:paired});
 assert.equal(nba.marketStressRequired,true);
 assert.equal(nba.marketStressStatus,'FAILS_RESEARCH_STRESS');
 assert.equal(nba.marketStressPass,false);
 assert.equal(nba.marketNoVigProbability,.5);
 assert.ok(nba.estimatedEv>0&&nba.marketStressEv<0);
 assert.equal(nba.validatedValue,false);assert.equal(nba.recommendation,false);
 const nfl=evaluate({...args,marketStressSport:'NFL',quote:paired});
 assert.equal(nfl.marketStressProbability,.5);assert.equal(nfl.marketStressPass,false);
 const missing=evaluate({...args,marketStressSport:'NBA',quote:{...paired,opposite_american_odds:undefined}});
 assert.equal(missing.marketStressStatus,'MISSING_PAIRED_MAIN');assert.equal(missing.marketStressPass,false);
 const stale=evaluate({...args,marketStressSport:'NBA',quote:{...paired,opposite_observed_at:'2026-12-17T14:55:00Z'}});
 assert.equal(stale.marketStressStatus,'MISSING_PAIRED_MAIN');
 const weak=evaluate({...args,marketStressSport:'NBA',quote:paired,forecast:{...forecast,winProbability:.4}});
 assert.equal(weak.marketStressProbability,.4);assert.ok(weak.marketStressEv<0);
 const push=evaluate({...args,marketStressSport:'NBA',quote:paired,forecast:{...forecast,winProbability:.55,pushProbability:.1}});
 assert.ok(Math.abs(push.modelDecisiveProbability-.55/.9)<1e-12);
 assert.ok(Math.abs(push.marketStressEv-.9*(push.marketStressProbability*push.decimal-1))<1e-12);
 // Exact zero-vig synthetic pair; surviving is research-only, never approval.
 const soft=evaluate({...args,marketStressSport:'NBA',quote:{...paired,opposite_american_odds:110}});
 assert.equal(soft.marketStressPass,true);assert.equal(soft.validatedValue,false);assert.equal(soft.recommendation,false);
 const lock=require('../research/betting_opportunity_forward_shadow.json');
 assert.equal(nba.marketStressWeight,lock.frozen_blend_weights.NBA.weight);
 assert.equal(nfl.marketStressWeight,lock.frozen_blend_weights.NFL.weight);
});
