/* Independent price comparison. Never changes the underlying matchup score.
 * This is a research layer, not an assertion of positive realized edge. */
(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 root.PropShopValue=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const unit=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1;
 const odds=raw=>{
  if(!Number.isSafeInteger(raw)||Math.abs(raw)<100||Math.abs(raw)>100000)return null;
  const decimal=raw>0?1+raw/100:1+100/-raw;
  return {decimal,breakEven:1/decimal};
 };
 const timestamp=t=>typeof t==='string'?Date.parse(t):NaN;
 const recent=(t,now,age)=>Number.isFinite(timestamp(t))&&timestamp(t)<=now&&now-timestamp(t)<=age;
 // Locked challenger, declared 2026-12-23 in research/betting_opportunity_forward_shadow.json.
 // These are research weights, NOT calibrated live forecasts or a promotion.
 const marketWeight=Object.freeze({NBA:.95,NFL:1});
 function marketStress({sport,quote,win,push,now=Date.now(),maxAgeMs=900000}){
  if(!Object.hasOwn(marketWeight,sport))return {marketStressRequired:false};
  const held={marketStressRequired:true,marketStressPass:false,marketStressStatus:'MISSING_PAIRED_MAIN'};
  const a=odds(quote?.american_odds),b=odds(quote?.opposite_american_odds);
  if(!a||!b||quote.line_type!=='main'||!recent(quote.observed_at,now,maxAgeMs)||
     !recent(quote.opposite_observed_at,now,maxAgeMs)||Math.abs(timestamp(quote.observed_at)-timestamp(quote.opposite_observed_at))>120000||
     !Number.isFinite(timestamp(quote.commence_time))||timestamp(quote.commence_time)<=now||!unit(win)||!unit(push)||push>=1||win>1-push+1e-12)return held;
  const book=a.breakEven/(a.breakEven+b.breakEven),model=Math.min(1,win/(1-push));
  const logit=p=>{p=Math.min(1-1e-9,Math.max(1e-9,p));return Math.log(p/(1-p));};
  const w=marketWeight[sport],blended=w===1?book:1/(1+Math.exp(-(w*logit(book)+(1-w)*logit(model))));
  // Stress test only: never let the book increase the independent forecast.
  const stressed=Math.min(model,blended),marketStressEv=(1-push)*(stressed*a.decimal-1);
  return {marketStressRequired:true,marketStressPass:marketStressEv>1e-12,marketStressStatus:marketStressEv>1e-12?'SURVIVES_RESEARCH_STRESS':'FAILS_RESEARCH_STRESS',
   marketNoVigProbability:book,modelDecisiveProbability:model,marketStressProbability:stressed,marketStressEv,marketStressWeight:w};
 }
 function stressLabel(v){
  if(!v?.marketStressRequired)return null;
  if(v.marketStressStatus==='MISSING_PAIRED_MAIN'||!Number.isFinite(v.marketStressEv))return 'HOLD · matching opposite Hard Rock main price unavailable';
  if(!v.marketStressPass)return 'PASS · estimated edge does not survive market stress';
  return null;
 }
 function stressText(v){
  if(!v?.marketStressRequired)return '';
  if(!Number.isFinite(v.marketNoVigProbability)||!Number.isFinite(v.marketStressEv))return ' · Two-sided market comparison unavailable';
  return ' · Hard Rock no-vig '+(100*v.marketNoVigProbability).toFixed(1)+'% · market-stressed EV '+(100*v.marketStressEv).toFixed(1)+'% (research only)';
 }
 function evaluate({matchupScore,minScore,forecast,quote,now=Date.now(),maxAgeMs=900000,marketStressSport}={}){
  const score=Number.isFinite(matchupScore)?matchupScore:null;
  const base={matchupScore:score,validatedValue:false,recommendation:false,estimatedEv:null};
  const pass=(status,extra={})=>({...base,status,...extra});
  if(!Number.isFinite(minScore)||minScore<0||minScore>100||score===null||score<0||score>100)return pass('SCORE_UNAVAILABLE');
  if(score<minScore)return pass('MATCHUP_FILTER');
  if(!quote||quote.bookmaker!=='hardrockbet'||!recent(quote.observed_at,now,maxAgeMs)||timestamp(quote.commence_time)<=now||!Number.isFinite(timestamp(quote.commence_time)))return pass('PRICE_MISSING_OR_STALE');
  const q=odds(quote.american_odds);if(!q)return pass('INVALID_PRICE');
  // The caller must resolve identities and exact thresholds against the model;
  // no inferred alternate line, side, or player substitutions here.
  if(!forecast||!forecast.signature||forecast.signature!==quote.signature||
     !unit(forecast.winProbability)||!unit(forecast.pushProbability)||
     forecast.winProbability+forecast.pushProbability>1+1e-12)return pass('EXACT_FORECAST_UNAVAILABLE',{...q});
  const p=forecast.winProbability,push=forecast.pushProbability,loss=Math.max(0,1-p-push);
  if(push===1)return pass('NO_DECISIVE_OUTCOME',{...q});
  const estimatedEv=p*(q.decimal-1)-loss;
  const effectiveBreakEven=(1-push)*q.breakEven;
  const extra={...q,estimatedEv,winProbability:p,pushProbability:push,effectiveBreakEven,
   probabilityEdge:p-effectiveBreakEven,fairDecimal:p>0?(1-push)/p:null,...marketStress({sport:marketStressSport,quote,win:p,push,now,maxAgeMs})};
  // An unvalidated projection can show math but must never become a value play.
  const validation=forecast.validation;
  const approved=validation?.status==='APPROVED_OUT_OF_SAMPLE'&&
    typeof forecast.modelVersion==='string'&&forecast.modelVersion.length>0&&
    validation.modelVersion===forecast.modelVersion&&
    Number.isFinite(timestamp(validation.trainedThrough))&&
    timestamp(validation.trainedThrough)<timestamp(quote.commence_time)&&
    timestamp(validation.trainedThrough)<now&&unit(validation.conservativeWinProbability)&&
    validation.conservativeWinProbability<=p;
  if(!approved)return pass('UNCALIBRATED_RESEARCH_ONLY',extra);
  const low=validation.conservativeWinProbability;
  const conservativeEv=low*(q.decimal-1)-(1-low-push);
  // Do not introduce a tuned PLAY threshold until walk-forward evaluation.
  const validatedValue=conservativeEv>0&&(!extra.marketStressRequired||extra.marketStressPass);
  return pass(validatedValue?'VALIDATED_VALUE_REVIEW':'PASS_PRICE',
    {...extra,conservativeEv,validatedValue});
 }
 function decimalToAmerican(decimal){
  if(!Number.isFinite(decimal)||decimal<=1)return null;
  const raw=decimal>=2?Math.round((decimal-1)*100):Math.round(-100/(decimal-1));
  if(!Number.isFinite(raw))return null;
  return Math.abs(raw)<100?(raw>=0?100:-100):raw;
 }
 // Fair decimal price for the model's chance. Pushes reduce the amount at risk;
 // this is the same convention as evaluate() and parlay().
 function fairPrice({probability,pushProbability=0}={}){
  if(!unit(probability)||!unit(pushProbability)||probability+pushProbability>1+1e-12)return null;
  if(probability<=0)return {fairDecimal:null,fairAmerican:null};
  const fairDecimal=(1-pushProbability)/probability;
  return {fairDecimal,fairAmerican:decimalToAmerican(fairDecimal)};
 }
 function bestOffer(lines,review,{minOdds=-100000}={}){
  let best=null;
  for(const line of lines){
   const result=review(line);
   const price=result?.q?.american_odds,ev=result?.v?.estimatedEv;
   if(!odds(price)||price<minOdds||!Number.isFinite(ev)||ev<=0)continue;
   if(!best||ev>best.v.estimatedEv)best={line,...result};
  }
  return best;
 }
 function parlay({jointProbability,quotedDecimal,actualBookQuote=false,pushProbability=0}={}){
  if(!unit(jointProbability)||!unit(pushProbability)||jointProbability+pushProbability>1)return {status:'JOINT_FORECAST_MISSING'};
  const fairDecimal=jointProbability>0?(1-pushProbability)/jointProbability:null;
  if(!actualBookQuote||!Number.isFinite(quotedDecimal)||quotedDecimal<=1)return {status:'COMBINED_PRICE_REQUIRED',fairDecimal,estimatedEv:null,recommendation:false};
  // Combined book settlement can reprice pushes/voids. Use conservative
  // full-loss treatment for non-winning paths until those terms are modeled.
  return {status:'PARLAY_RESEARCH_ONLY',fairDecimal,estimatedEv:jointProbability*quotedDecimal-1,recommendation:false};
 }
 return {evaluate,parlay,bestOffer,decimalToAmerican,fairPrice,marketStress,stressLabel,stressText};
});
