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
